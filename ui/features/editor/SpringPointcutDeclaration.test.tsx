// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { getDraft, putDraft } from "./drafts.ts";
import {
  FileEditor,
  type EditorLocation,
  type OpenEditorLocation,
} from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));

const session = "pointcut-session";
const path = "orders/src/main/java/example/Audit.java";
const source =
  '\ufeffclass Audit {\r\n  @Before("local()") void before() {}\r\n}\r\n';
const title = "ポイントカットの宣言を開く";
const version = "a".repeat(64);
const location = {
  path: "orders/src/main/java/example/shared/Common.java",
  line: 8,
  column: 9,
  version,
  javaSnapshot: {
    path,
    directory: "orders/src/main/java",
    version,
    purpose: "springPointcuts",
  },
};

function file(
  openLocation: OpenEditorLocation,
  currentSession = session,
  currentPath = path,
  destination?: EditorLocation,
) {
  return (
    <SnippetLibrary>
      <FileEditor
        session={currentSession}
        path={currentPath}
        after={source}
        onSave={async () => {}}
        openLocation={openLocation}
        location={destination}
        structureTreeOpen={false}
        setStructureTreeOpen={() => {}}
      />
    </SnippetLibrary>
  );
}

function bridge(search: (...args: unknown[]) => unknown, cancel = vi.fn()) {
  vi.stubGlobal("grove", {
    invoke: async (operation: string, ...args: unknown[]) => {
      if (operation === "springPointcutDeclaration") return search(...args);
      if (operation === "cancelSpringPointcutDeclaration")
        return cancel(...args);
    },
    on: () => () => {},
  });
  return cancel;
}

beforeEach(() => {
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(putDraft).mockResolvedValue(false);
  stubMonacoEnvironment();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("ファイル操作から BOM と CRLF を含む保存版でカーソルの参照先を開く", async () => {
  const search = vi
    .fn()
    .mockResolvedValue({ kind: "found", location, name: "excluded" });
  bridge(search);
  const openLocation = vi.fn<OpenEditorLocation>().mockResolvedValue(true);
  render(file(openLocation));
  await screen.findByText("保存済み");
  act(() => editor.getEditors()[0]?.setPosition({ lineNumber: 2, column: 12 }));
  fireEvent.click(screen.getByRole("button", { name: "このファイルの操作" }));
  const searchbox = screen.getByRole("searchbox", {
    name: "ファイルの操作を検索",
  });
  fireEvent.change(searchbox, { target: { value: "pointcut" } });
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: title })),
  );
  expect(search).toHaveBeenCalledWith(
    session,
    path,
    expect.any(String),
    source,
    source.indexOf("local"),
  );
  expect(openLocation).toHaveBeenCalledWith(
    { session, ...location },
    { before: "", match: "excluded", after: "", select: true },
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  expect(searchbox.isConnected).toBe(false);
});

async function activate() {
  await screen.findByText("保存済み");
  const opener = screen.getByRole("button", { name: title });
  fireEvent.click(opener);
  return { opener, panel: screen.getByRole("region", { name: title }) };
}

test("検索中に参照元のカーソルを動かすと古い結果で移動しない", async () => {
  const pending = deferred<{ kind: "found"; location: typeof location }>();
  const search = vi.fn().mockReturnValue(pending.promise);
  const cancel = bridge(search);
  const openLocation = vi.fn<OpenEditorLocation>();
  render(file(openLocation));
  await activate();
  act(() => editor.getEditors()[0]?.setPosition({ lineNumber: 2, column: 19 }));
  expect(cancel).toHaveBeenCalledWith(session, search.mock.calls[0][2]);
  await act(async () => pending.resolve({ kind: "found", location }));
  expect(openLocation).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: title })).toBeNull();
});

test("本文を編集すると検索を取り消し、次の操作では保存を案内する", async () => {
  const pending = deferred<{ kind: "found"; location: typeof location }>();
  const search = vi.fn().mockReturnValue(pending.promise);
  const cancel = bridge(search);
  const openLocation = vi.fn<OpenEditorLocation>();
  render(file(openLocation));
  const { opener } = await activate();
  act(() =>
    editor.getEditors()[0]?.getModel()?.setValue("class Audit { int draft; }"),
  );
  expect(cancel).toHaveBeenCalledWith(session, search.mock.calls[0][2]);
  await act(async () => pending.resolve({ kind: "found", location }));
  expect(openLocation).not.toHaveBeenCalled();
  fireEvent.click(opener);
  expect(
    within(screen.getByRole("region", { name: title })).getByRole("alert")
      .textContent,
  ).toContain("ファイルを保存してから");
  expect(search).toHaveBeenCalledTimes(1);
});

test("版を確認中にセッションを移ると移動を中断して古いエラーを表示しない", async () => {
  bridge(vi.fn().mockResolvedValue({ kind: "found", location }));
  const pending = deferred<boolean>();
  const openLocation = vi
    .fn<OpenEditorLocation>()
    .mockReturnValue(pending.promise);
  const view = render(file(openLocation));
  await activate();
  await act(async () => {});
  const [, , signal, report] = openLocation.mock.calls[0];
  view.rerender(file(openLocation, "other-session"));
  expect(signal.aborted).toBe(true);
  await act(async () => {
    report?.("古いエラー");
    pending.resolve(false);
  });
  expect(screen.queryByText("古いエラー")).toBeNull();
  expect(screen.queryByRole("region", { name: title })).toBeNull();
});

test("IME 変換中は中断せず、確定後の Escape で操作ボタンへ戻る", async () => {
  const pending = deferred<{ kind: "found"; location: typeof location }>();
  const search = vi.fn().mockReturnValue(pending.promise);
  const cancel = bridge(search);
  const openLocation = vi.fn<OpenEditorLocation>();
  render(file(openLocation));
  const { opener, panel } = await activate();
  fireEvent.keyDown(panel, { key: "Escape", isComposing: true });
  expect(within(panel).getByRole("status").textContent).toContain("検索中");
  expect(cancel).not.toHaveBeenCalled();
  fireEvent.keyDown(panel, { key: "Escape" });
  expect(cancel).toHaveBeenCalledWith(session, search.mock.calls[0][2]);
  expect(document.activeElement).toBe(opener);
  expect(panel.isConnected).toBe(false);
  await act(async () => pending.resolve({ kind: "found", location }));
  expect(openLocation).not.toHaveBeenCalled();
});

test("取消の要求が失敗しても検索を閉じ、遅れて届く結果を開かない", async () => {
  const pending = deferred<{ kind: "found"; location: typeof location }>();
  const search = vi.fn().mockReturnValue(pending.promise);
  const cancel = vi.fn().mockRejectedValueOnce(Error("disconnected"));
  bridge(search, cancel);
  const openLocation = vi.fn<OpenEditorLocation>();
  render(file(openLocation));
  const { opener, panel } = await activate();
  await act(async () =>
    fireEvent.click(within(panel).getByRole("button", { name: "取り消す" })),
  );
  expect(cancel).toHaveBeenCalledWith(session, search.mock.calls[0][2]);
  expect(document.activeElement).toBe(opener);
  expect(panel.isConnected).toBe(false);
  await act(async () => pending.resolve({ kind: "found", location }));
  expect(openLocation).not.toHaveBeenCalled();
});

test("移動時に版が変わったという案内を読み、閉じた後に再検索できる", async () => {
  const search = vi.fn().mockResolvedValue({ kind: "found", location });
  bridge(search);
  const openLocation = vi
    .fn<OpenEditorLocation>()
    .mockImplementationOnce(async (_location, _excerpt, _signal, report) => {
      report?.("検索後に Java ファイルが変わりました。");
      return false;
    })
    .mockResolvedValueOnce(true);
  render(file(openLocation));
  const { panel } = await activate();
  expect((await within(panel).findByRole("alert")).textContent).toContain(
    "検索後に Java ファイルが変わりました",
  );
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  await activate();
  await act(async () => {});
  expect(search).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("region", { name: title })).toBeNull();
});

test.each([
  ["noReference", "引数なしのポイントカット名"],
  ["annotationUnresolved", "注釈型を確認できませんでした"],
  ["unresolved", "一意の @Pointcut 宣言"],
  ["syntax", "Java の構文エラー"],
  ["sourceChanged", "変更を再読み込み"],
  ["busy", "Java ソースを解析中"],
  ["cancelled", "検索を取り消しました"],
  ["outsideRoot", "src/main/java"],
  ["projectMissingDirectory", "src/main/java"],
  ["tooLarge", "検索上限"],
  ["projectTooLarge", "検索上限"],
  ["incomplete", "読み取れない Java ファイル"],
  ["jdk", "PATH に JDK 17"],
  ["timeout", "解析が時間内に終わりませんでした"],
  ["outputLimit", "解析結果が出力上限を超えました"],
] as const)(
  "検索結果 %s で理由を伝えて移動を保留する",
  async (kind, message) => {
    bridge(vi.fn().mockResolvedValue({ kind }));
    const openLocation = vi.fn<OpenEditorLocation>();
    render(file(openLocation));
    const { panel } = await activate();
    expect((await within(panel).findByRole("alert")).textContent).toContain(
      message,
    );
    expect(openLocation).not.toHaveBeenCalled();
  },
);

test("検索や移動に失敗してエラーが戻らない場合はやり直しを案内する", async () => {
  const search = vi
    .fn()
    .mockRejectedValueOnce(Error("failed"))
    .mockResolvedValueOnce({ kind: "found", location });
  bridge(search);
  const openLocation = vi.fn<OpenEditorLocation>().mockResolvedValue(false);
  render(file(openLocation));
  const initial = await activate();
  expect(
    (await within(initial.panel).findByRole("alert")).textContent,
  ).toContain("もう一度試してください");
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  const retry = await activate();
  expect((await within(retry.panel).findByRole("alert")).textContent).toContain(
    "もう一度試してください",
  );
  expect(openLocation).toHaveBeenCalledTimes(1);
});

test.each([
  "orders/src/test/java/Audit.java",
  "orders/src/main/java/module-info.java",
])("%s にポイントカット操作を表示しない", async (path) => {
  const search = vi.fn();
  bridge(search);
  render(file(vi.fn<OpenEditorLocation>(), session, path));
  await screen.findByText("保存済み");
  expect(screen.queryByRole("button", { name: title })).toBeNull();
  expect(search).not.toHaveBeenCalled();
});

test("移動先の同じ行で照合できた識別子の範囲を選ぶ", async () => {
  bridge(vi.fn());
  const openLocation = vi.fn<OpenEditorLocation>();
  const view = render(file(openLocation));
  await screen.findByText("保存済み");
  view.rerender(
    file(openLocation, session, path, {
      line: 2,
      column: 12,
      excerpt: { before: "", match: "local", after: "", select: true },
    }),
  );
  const pane = editor.getEditors()[0];
  expect(pane.getPosition()).toMatchObject({ lineNumber: 2, column: 12 });
  expect(pane.getModel()?.getValueInRange(pane.getSelection()!)).toBe("local");
  view.rerender(
    file(openLocation, session, path, {
      line: 2,
      column: 12,
      excerpt: { before: "", match: "other", after: "", select: true },
    }),
  );
  expect(pane.getSelection()?.isEmpty()).toBe(true);
});
