// @vitest-environment jsdom
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { editor } from "monaco-editor/editor/editor.api.js";
import init from "sql.js/dist/sql-wasm-inline.js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { getDraft, putDraft } from "../editor/drafts.ts";
import { FileEditor } from "../editor/FileEditor.tsx";
import { SnippetLibrary } from "../editor/SnippetLibrary.tsx";
import {
  trySnapshotMigration,
  type MigrationReply,
  type MigrationRequest,
} from "./snapshotMigration.ts";

vi.mock("../editor/drafts.ts", () => ({
  getDraft: vi.fn(),
  putDraft: vi.fn(),
}));

const sqlite = await init({ useOldExtensionFunctions: false });
const invoke = vi.fn<Window["grove"]["invoke"]>();
const session = "orders";
const path = "fixtures/snapshot orders.SQLITE3";
const displayedPath = '"fixtures/snapshot\\u{20}orders.SQLITE3"';
const originalSource = "-- このスクリプトを編集する";

class MigrationWorker {
  onmessage: ((event: MessageEvent<MigrationReply>) => void) | null = null;

  postMessage(request: MigrationRequest) {
    this.onmessage?.(
      new MessageEvent("message", {
        data: trySnapshotMigration(sqlite, request),
      }),
    );
  }

  terminate() {}
}

beforeEach(() => {
  stubMonacoEnvironment();
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(putDraft).mockResolvedValue(false);
  invoke.mockReset();
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
  vi.stubGlobal("Worker", MigrationWorker);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function snapshot(sql: string, onTestFinished: (cleanup: () => void) => void) {
  const scratch = mkdtempSync(join(tmpdir(), "grove-migration-ui-"));
  onTestFinished(() => rmSync(scratch, { recursive: true, force: true }));
  const file = join(scratch, "orders.sqlite");
  {
    using database = new DatabaseSync(file);
    database.exec(sql);
  }
  const bytes = () => Uint8Array.from(readFileSync(file)).buffer;
  invoke.mockImplementation(async (key) =>
    key === "sqliteSnapshot" ? { kind: "sqlite", bytes: bytes() } : undefined,
  );
  return { file, bytes };
}

async function openEditor(source: string, files: readonly string[] = [path]) {
  const save = vi.fn(async () => {});
  const editorView = (projectFiles: readonly string[]) => (
    <SnippetLibrary>
      <FileEditor
        session={session}
        path="migration.sql"
        after={source}
        projectFiles={projectFiles}
        onSave={save}
        openLocation={async () => false}
        structureTreeOpen={false}
        setStructureTreeOpen={() => {}}
      />
    </SnippetLibrary>
  );
  const view = render(editorView(files));
  await screen.findByText("保存済み");
  const click = (button: HTMLButtonElement) => {
    button.focus();
    fireEvent.click(button);
  };
  const open = () => click(screen.getByRole("button", { name: "移行を試す" }));
  const trial = () =>
    within(screen.getByRole("region", { name: "SQLite の移行を試す" }));
  const picker = () =>
    trial().getByRole<HTMLSelectElement>("combobox", { name: "静止コピー" });
  const run = () =>
    trial().getByRole<HTMLButtonElement>("button", { name: "SQL を試す" });
  async function select(file: string) {
    await screen.findByRole("region", { name: "SQLite の移行を試す" });
    fireEvent.change(picker(), { target: { value: file } });
  }
  return {
    click,
    open,
    trial,
    picker,
    run,
    save,
    select,
    files: (next: readonly string[]) => view.rerender(editorView(next)),
  };
}

const orderSchema = `
  CREATE TABLE customers (id INTEGER PRIMARY KEY);
  CREATE TABLE orders (id INTEGER PRIMARY KEY, buyer INTEGER REFERENCES customers(id));
`;

test("未保存の SQL を選んだ静止コピーで試し、外部キー違反と定義の前後を表示する", async ({
  onTestFinished,
}) => {
  const { file, bytes } = snapshot(
    orderSchema + "PRAGMA foreign_keys=OFF; INSERT INTO orders VALUES (1, 7);",
    onTestFinished,
  );
  const original = bytes();
  const app = await openEditor(originalSource, [path, "review.md"]);
  const draft = `
    INSERT INTO customers VALUES (7);
    ALTER TABLE orders ADD COLUMN total INTEGER;
  `;
  const pane = editor.getEditors()[0];
  const model = pane?.getModel();
  if (!pane || !model) throw Error("SQL エディターを開けませんでした。");
  act(() => model.setValue(draft));
  app.open();
  const region = await screen.findByRole("region", {
    name: "SQLite の移行を試す",
  });
  expect(document.activeElement).toBe(app.picker());
  expect(app.run().disabled).toBe(true);
  expect(
    within(region).queryByRole("option", { name: "review.md" }),
  ).toBeNull();
  expect(invoke).not.toHaveBeenCalledWith(
    "sqliteSnapshot",
    expect.anything(),
    expect.anything(),
  );
  await app.select(path);
  expect(app.picker().title).toBe(displayedPath);
  expect(
    app.trial().getByText(displayedPath, { selector: "code" }),
  ).toBeTruthy();
  app.click(app.run());
  const differences = within(
    await app.trial().findByRole("list", { name: "スキーマの差分" }),
  );
  expect(
    differences.getByRole("button", { name: /^変更\s*テーブル\s*orders$/ }),
  ).toBeTruthy();
  expect(
    app.trial().getByRole("region", { name: "比較元の定義" }).textContent,
  ).toContain(
    "CREATE TABLE orders (id INTEGER PRIMARY KEY, buyer INTEGER REFERENCES customers(id))",
  );
  expect(
    app.trial().getByRole("region", { name: "比較先の定義" }).textContent,
  ).toContain(
    "CREATE TABLE orders (id INTEGER PRIMARY KEY, buyer INTEGER REFERENCES customers(id), total INTEGER)",
  );
  expect(
    app.trial().getByRole("region", { name: "外部キー違反" }).textContent,
  ).toMatch(/試行前違反 1 件試行後違反 0 件/);
  expect(invoke).toHaveBeenCalledWith("sqliteSnapshot", session, path);
  expect(model.getValue()).toBe(draft);
  expect(app.save).not.toHaveBeenCalled();
  expect(bytes()).toEqual(original);
  using database = new DatabaseSync(file, { readOnly: true });
  expect(database.prepare("SELECT * FROM customers").all()).toEqual([]);
  expect(database.prepare("SELECT * FROM orders").all()).toEqual([
    { id: 1, buyer: 7 },
  ]);
  app.click(screen.getByRole("button", { name: "閉じる" }));
  pane.focus();
  const editorFocus = document.activeElement;
  fireEvent.click(screen.getByRole("button", { name: "移行を試す" }));
  await screen.findByRole("region", { name: "SQLite の移行を試す" });
  expect(document.activeElement).toBe(editorFocus);
  expect(app.picker().value).toBe("");
});

test.for([
  {
    source: "SELECT * FROM orders; INSERT INTO orders VALUES (1, 987);",
    notice: "SQL の 2 文目で停止しました。",
    detail: "FOREIGN KEY constraint failed",
    foreignKeys: "外部キー違反試行前違反 0 件試行後未検査",
  },
  {
    source: "SAVEPOINT draft; CREATE TABLE changes (id);",
    notice:
      "トランザクションが開いたままです。COMMIT、ROLLBACK、または RELEASE を確認してください。",
    detail: undefined,
    foreignKeys: "外部キー違反試行前違反 0 件試行後未検査",
  },
  {
    source: "CREATE TABLE first(id);\0CREATE TABLE second(id);",
    notice:
      "SQL に NUL 文字が含まれています。その文字を削除して再試行してください。",
    detail: undefined,
    foreignKeys: undefined,
  },
] as const)(
  "途中までしか実行できない場合に確認できた結果を表示する（$notice）",
  async ({ source, notice, detail, foreignKeys }, { onTestFinished }) => {
    snapshot(orderSchema, onTestFinished);
    const app = await openEditor(source);
    app.open();
    await app.select(path);
    app.click(app.run());
    const alert = await app.trial().findByRole("alert");
    expect(alert.textContent).toBe(notice + (detail ?? ""));
    const checks = app.trial().queryByRole("region", { name: "外部キー違反" });
    expect(checks?.textContent).toBe(foreignKeys);
    expect(
      app.trial().queryByRole("list", { name: "スキーマの差分" }),
    ).toBeNull();
  },
);

test("1,001件を超える外部キー違反と後続の検査失敗を試行前後で区別する", async ({
  onTestFinished,
}) => {
  snapshot(
    orderSchema +
      `
      PRAGMA foreign_keys=OFF;
      WITH RECURSIVE ids(id) AS (VALUES (1) UNION ALL SELECT id + 1 FROM ids WHERE id < 1002)
      INSERT INTO orders SELECT id, id FROM ids;
    `,
    onTestFinished,
  );
  const app = await openEditor(
    "CREATE TABLE broken (buyer INTEGER REFERENCES customers (missing));",
  );
  app.open();
  await app.select(path);
  app.click(app.run());
  const checks = within(
    await app.trial().findByRole("region", { name: "外部キー違反" }),
  );
  expect(checks.getByText("違反 1001 件以上（検査上限）")).toBeTruthy();
  expect(checks.getByText(/検査失敗（\d+ 件を検出）/)).toBeTruthy();
  expect(checks.getByText(/foreign key mismatch/)).toBeTruthy();
});

test.for([
  [
    "試行前",
    `CREATE VIEW notes AS SELECT '${"x".repeat(65_536)}';`,
    "DROP VIEW notes;",
  ],
  ["試行後", "", `CREATE VIEW notes AS SELECT '${"x".repeat(65_536)}';`],
] as const)(
  "%sのスキーマ比較が上限に達しても SQL の完了と外部キーの前後を表示する",
  async ([side, initial, source], { onTestFinished }) => {
    snapshot(orderSchema + initial, onTestFinished);
    const app = await openEditor(source);
    app.open();
    await app.select(path);
    app.click(app.run());
    expect((await app.trial().findByRole("alert")).textContent).toBe(
      `${side}のスキーマが比較の上限を超えています。`,
    );
    expect(app.trial().getByText("SQL を最後まで実行しました。")).toBeTruthy();
    expect(app.trial().getAllByText("違反 0 件")).toHaveLength(2);
    expect(
      app.trial().queryByRole("list", { name: "スキーマの差分" }),
    ).toBeNull();
  },
);

test("適用後のスキーマを読み取れない場合は SQL の完了と区別して知らせ、元ファイルを保つ", async ({
  onTestFinished,
}) => {
  const { bytes } = snapshot(orderSchema, onTestFinished);
  const original = bytes();
  const app = await openEditor(`
    PRAGMA writable_schema=ON;
    UPDATE sqlite_schema SET sql=NULL WHERE name='orders';
  `);
  app.open();
  await app.select(path);
  app.click(app.run());
  expect((await app.trial().findByRole("alert")).textContent).toBe(
    "試行後のスキーマを読み取れませんでした。",
  );
  expect(app.trial().getByText("SQL を最後まで実行しました。")).toBeTruthy();
  expect(bytes()).toEqual(original);
});

test("中止後に同じコピーを試し直せて、コピーが一覧からなくなると選び直すように案内する", async ({
  onTestFinished,
}) => {
  const { bytes } = snapshot(orderSchema, onTestFinished);
  const read = deferred<unknown>();
  invoke.mockImplementation((key) =>
    key === "sqliteSnapshot" ? read.promise : Promise.resolve(undefined),
  );
  const app = await openEditor("ALTER TABLE orders ADD COLUMN total INTEGER;");
  app.open();
  await app.select(path);
  app.click(app.run());
  expect(app.trial().getByText("試行中…")).toBeTruthy();
  const form = app.run().form;
  if (!form) throw Error("移行試行のフォームがありません。");
  fireEvent.submit(form);
  expect(
    invoke.mock.calls.filter(([key]) => key === "sqliteSnapshot"),
  ).toHaveLength(1);
  app.click(app.trial().getByRole("button", { name: "中止" }));
  expect(app.trial().getByText("試行を中止しました。")).toBeTruthy();
  expect(document.activeElement).toBe(app.run());
  await act(async () => read.resolve({ kind: "sqlite", bytes: bytes() }));
  expect(
    app.trial().queryByRole("list", { name: "スキーマの差分" }),
  ).toBeNull();
  app.click(app.run());
  expect(
    await app.trial().findByRole("list", { name: "スキーマの差分" }),
  ).toBeTruthy();
  app.files(["migration.sql"]);
  expect((await app.trial().findByRole("alert")).textContent).toBe(
    "静止コピーがファイル一覧からなくなりました。選び直してください。",
  );
  expect(app.picker().value).toBe("");
  expect(app.run().disabled).toBe(true);
  expect(
    app
      .trial()
      .getByText(
        "同じ作業ツリーのファイル一覧に静止コピーを用意してください。",
      ),
  ).toBeTruthy();
});

test.for([
  [{ kind: "unsafe" }, /WAL やジャーナル/],
  [{ kind: "changed" }, /読み取り中に静止コピーまたは保存先が変わりました/],
  [
    { kind: "text", text: "通常のファイル" },
    /SQLite の静止コピーを認識できませんでした/,
  ],
  [undefined, /静止コピーを読み取れませんでした/],
] as const)(
  "コピー取得の結果に合わせて次の操作を知らせる（%j）",
  async ([read, warning]) => {
    invoke.mockImplementation(async (key) => {
      if (key !== "sqliteSnapshot") return;
      if (!read) throw Error("File read error");
      return read;
    });
    const app = await openEditor("SELECT 1;");
    app.open();
    await app.select(path);
    app.click(app.run());
    expect((await app.trial().findByRole("alert")).textContent).toMatch(
      warning,
    );
    expect(
      app.trial().queryByRole("region", { name: "外部キー違反" }),
    ).toBeNull();
  },
);

test("結果が届く直前に中止して試し直しても古い結果が表示されず、新しい試行は一度だけ走る", async ({
  onTestFinished,
}) => {
  snapshot(orderSchema, onTestFinished);
  const execute = MigrationWorker.prototype.postMessage;
  const replies: (() => void)[] = [];
  vi.spyOn(MigrationWorker.prototype, "postMessage").mockImplementation(
    function (this: MigrationWorker, request) {
      replies.push(() => execute.call(this, request));
    },
  );
  const app = await openEditor("ALTER TABLE orders ADD COLUMN total INTEGER;");
  app.open();
  await app.select(path);
  await act(async () => app.click(app.run()));
  expect(replies).toHaveLength(1);
  const form = app.run().form;
  if (!form) throw Error("移行試行のフォームがありません。");
  await act(async () => {
    replies[0]();
    app.click(app.trial().getByRole("button", { name: "中止" }));
    fireEvent.submit(form);
  });
  expect(app.trial().getByText("試行中…")).toBeTruthy();
  expect(
    app.trial().queryByRole("list", { name: "スキーマの差分" }),
  ).toBeNull();
  await act(async () => {
    fireEvent.submit(form);
  });
  expect(replies).toHaveLength(2);
  await act(async () => replies[1]());
  expect(
    app.trial().getByRole("list", { name: "スキーマの差分" }),
  ).toBeTruthy();
});

test("Worker が8秒応答しなければ終了して元のコピーを選んだまま再試行できる", async ({
  onTestFinished,
}) => {
  const { bytes } = snapshot(orderSchema, onTestFinished);
  const original = bytes();
  const execute = vi.spyOn(MigrationWorker.prototype, "postMessage");
  execute.mockImplementationOnce(() => {});
  const terminate = vi.spyOn(MigrationWorker.prototype, "terminate");
  const app = await openEditor("SELECT * FROM orders;");
  app.open();
  await app.select(path);
  vi.useFakeTimers();
  try {
    await act(async () => app.click(app.run()));
    expect(app.trial().getByText("試行中…")).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(8_000));
    expect(app.trial().getByRole("alert").textContent).toBe(
      "SQLite の処理が8秒を超えたため試行を停止しました。",
    );
    expect(terminate).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
  expect(app.picker().value).toBe(path);
  app.click(app.run());
  expect(
    await app.trial().findByText("スキーマに差分がありません。"),
  ).toBeTruthy();
  expect(bytes()).toEqual(original);
});

test("Worker を起動できない場合は試行できなかったと表示する", async ({
  onTestFinished,
}) => {
  snapshot(orderSchema, onTestFinished);
  vi.stubGlobal(
    "Worker",
    class {
      constructor() {
        throw Error("Worker startup failed");
      }
    },
  );
  const app = await openEditor("SELECT 1;");
  app.open();
  await app.select(path);
  app.click(app.run());
  expect((await app.trial().findByRole("alert")).textContent).toBe(
    "移行を試せませんでした。",
  );
  expect(
    app.trial().queryByRole("region", { name: "外部キー違反" }),
  ).toBeNull();
});

test("トランザクション状態の検査に失敗した場合は Worker から受け取った詳細を表示する", async ({
  onTestFinished,
}) => {
  snapshot(orderSchema, onTestFinished);
  vi.spyOn(MigrationWorker.prototype, "postMessage").mockImplementationOnce(
    function (this: MigrationWorker) {
      const data: MigrationReply = {
        kind: "transactionCheckFailed",
        message: "out of memory",
        foreignKeysBefore: { kind: "counted", count: 0 },
      };
      this.onmessage?.(new MessageEvent("message", { data }));
    },
  );
  const app = await openEditor("SELECT 1;");
  app.open();
  await app.select(path);
  app.click(app.run());
  const alert = within(await app.trial().findByRole("alert"));
  expect(
    alert.getByText("トランザクションの状態を確認できませんでした。"),
  ).toBeTruthy();
  expect(alert.getByText("out of memory")).toBeTruthy();
  expect(app.trial().getByText("未検査")).toBeTruthy();
  expect(
    app.trial().queryByRole("list", { name: "スキーマの差分" }),
  ).toBeNull();
});
