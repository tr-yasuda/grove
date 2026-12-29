// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FlywayReviewResult } from "../../../src/modules/flyway/reviewContract.ts";
import { deferred } from "../../../test/deferred.ts";
import { FlywayReview } from "./FlywayReview.tsx";
import { ReviewToolbar } from "./ReviewToolbar.tsx";

const base = "a".repeat(40);
const title = "Flyway SQL の差分";
const roots = ["billing/sql", "orders/sql"];
const noChanges = {
  kind: "compared",
  changes: [],
  collisions: [],
} satisfies FlywayReviewResult;

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
});

async function fillRoots(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: title }));
  const dialog = within(screen.getByRole("dialog", { name: title }));
  await user.type(
    dialog.getByRole("textbox", { name: "SQL ルート" }),
    roots.join("\n"),
  );
  await user.click(dialog.getByRole("button", { name: "比較する" }));
  return dialog;
}

it("セッションまたは比較元の切替後に古い成功が新しい比較画面に届かない", async ({
  onTestFinished,
}) => {
  const consoleErrors = vi.spyOn(console, "error");
  onTestFinished(() => {
    consoleErrors.mockRestore();
  });
  const prior = deferred<FlywayReviewResult>();
  const current = deferred<FlywayReviewResult>();
  const invoke = vi
    .fn()
    .mockImplementationOnce(() => prior.promise)
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(() => current.promise);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  const props = {
    editing: false,
    old: "",
    target: "",
    split: false,
    points: [],
    divide: vi.fn(),
    from: vi.fn(),
    to: vi.fn(),
    open: vi.fn(),
  };
  const nextBase = "b".repeat(40);
  const view = render(<ReviewToolbar {...props} base={base} session="first" />);
  const first = await fillRoots(user);
  expect(first.getByRole("status").textContent).toContain("SQL を比較中");
  const request = invoke.mock.calls[0][3];
  expect(invoke).toHaveBeenNthCalledWith(
    1,
    "compareFlywayMigrations",
    "first",
    { base, roots },
    request,
  );
  view.rerender(<ReviewToolbar {...props} base={nextBase} session="second" />);
  expect(invoke).toHaveBeenNthCalledWith(
    2,
    "cancelFlywayMigrationReview",
    "first",
    request,
  );
  const second = await fillRoots(user);
  expect(invoke).toHaveBeenNthCalledWith(
    3,
    "compareFlywayMigrations",
    "second",
    { base: nextBase, roots },
    expect.any(String),
  );
  await act(() =>
    prior.resolve({ kind: "missing", side: "base", path: "old" }),
  );
  expect(second.queryByRole("alert")).toBeNull();
  expect(second.getByRole("status").textContent).toContain("SQL を比較中");
  await act(() => current.resolve(noChanges));
  expect(second.getByRole("status").textContent).toBe(
    "指定したルートで、既定の命名規則に従う移行ファイルに差分はありません。",
  );
  view.rerender(
    <ReviewToolbar {...props} base={nextBase} session="second" target="c" />,
  );
  expect(screen.queryByRole("button", { name: title })).toBeNull();
  expect(
    consoleErrors.mock.calls.some(([message]) =>
      String(message).includes("Encountered two children with the same key"),
    ),
  ).toBe(false);
});

it.each([
  [
    { kind: "missing", side: "base", path: "billing/sql" },
    "比較元",
    "SQL ルートが見つかりません",
  ],
  [{ kind: "input", side: "worktree" }, "作業ツリー", "安全に読み取れません"],
  [
    { kind: "unsupported", side: "worktree", path: "billing/sql/other.sql" },
    "作業ツリー",
    "対応していない",
  ],
  [{ kind: "limited", side: "base" }, "比較元", "上限を超えました"],
  [
    { kind: "changed", side: "worktree", path: "orders/sql" },
    "作業ツリー",
    "読み取り中",
  ],
])(
  "部分結果を表示せず失敗した側と理由を知らせる (%#)",
  async (failure, side, reason) => {
    vi.stubGlobal("grove", { invoke: vi.fn().mockResolvedValue(failure) });
    const user = userEvent.setup();
    render(<FlywayReview session="review" base={base} />);
    const dialog = await fillRoots(user);
    const alert = await dialog.findByRole("alert");
    expect(alert.textContent).toContain(side);
    expect(alert.textContent).toContain(reason);
    expect(alert.querySelector("code")?.textContent).toBe(
      "path" in failure ? failure.path : undefined,
    );
  },
);

it("要求の拒否に含まれる値を UI に表示しない", async () => {
  vi.stubGlobal("grove", {
    invoke: vi.fn().mockRejectedValue(new Error("endpoint response detail")),
  });
  const user = userEvent.setup();
  render(<FlywayReview session="review" base={base} />);
  const alert = await (await fillRoots(user)).findByRole("alert");
  expect(alert.textContent).toContain("比較を開始できませんでした");
  expect(alert.textContent).not.toContain("安全に読み取れません");
  expect(alert.textContent).not.toContain("endpoint response detail");
});

it("追加・削除・変更されたソースと版の衝突を表示し、表示する版を選べる", async () => {
  const script = {
    description: "",
    sql: { path: "db/V2.sql", text: "select 2;" },
  };
  const repeatable = {
    description: "totals",
    sql: { path: "db/R__totals.sql", text: "select 3;\r\nselect 5;\n" },
  };
  const result: FlywayReviewResult = {
    kind: "compared",
    changes: [
      {
        migration: { kind: "versioned", version: "1" },
        status: "removed",
        before: {
          description: "init",
          sql: { path: "db/V1__init.sql", text: "select 1;" },
        },
      },
      {
        migration: { kind: "versioned", version: "2" },
        status: "added",
        after: script,
      },
      {
        migration: { kind: "repeatable", description: "totals" },
        status: "modified",
        before: repeatable,
        after: {
          ...repeatable,
          sql: { ...repeatable.sql, text: "select 3;\nselect 5;\rselect 4;" },
        },
        sqlChanged: true,
        configChanged: false,
      },
    ],
    collisions: [
      {
        migration: { kind: "versioned", version: "10" },
        before: [],
        after: [
          {
            description: "summary",
            sql: { path: "db/V10__summary.sql", text: "select 10;" },
          },
          {
            description: "total",
            sql: { path: "compat/V010__total.sql", text: "select 100;" },
          },
        ],
      },
    ],
  };
  vi.stubGlobal("grove", { invoke: vi.fn().mockResolvedValue(result) });
  const user = userEvent.setup();
  render(<FlywayReview session="review" base={base} />);
  const dialog = await fillRoots(user);
  const changes = within(
    await dialog.findByRole("region", { name: "移行ファイルの差分" }),
  );
  expect(
    changes.getAllByRole("listitem").map((row) => row.textContent),
  ).toEqual([
    expect.stringContaining("削除"),
    expect.stringContaining("追加"),
    expect.stringContaining("SQL 本文"),
  ]);
  const collision = within(dialog.getByRole("region", { name: "移行の衝突" }));
  await user.click(
    collision.getByRole("button", {
      name: "作業ツリー · compat/V010__total.sql",
    }),
  );
  const source = within(
    screen.getByRole("dialog", { name: "比較時点のソース" }),
  );
  expect(
    source.getByRole<HTMLTextAreaElement>("textbox", { name: "ソース本文" })
      .value,
  ).toBe("select 100;");
  await user.click(source.getByText("閉じる", { selector: "button" }));
  expect(screen.queryByRole("dialog", { name: "比較時点のソース" })).toBeNull();
  await user.click(
    changes.getByRole("button", { name: "比較元 · db/R__totals.sql" }),
  );
  const beforeSource = within(
    screen.getByRole("dialog", { name: "比較時点のソース" }),
  );
  await user.click(beforeSource.getByRole("checkbox", { name: "改行を表示" }));
  expect(
    beforeSource.getByRole<HTMLTextAreaElement>("textbox", {
      name: "ソース本文",
    }).value,
  ).toBe("select 3; [CRLF]\nselect 5; [LF]\n");
  await user.click(beforeSource.getByText("閉じる", { selector: "button" }));
  await user.click(
    changes.getByRole("button", { name: "作業ツリー · db/R__totals.sql" }),
  );
  const afterSource = within(
    screen.getByRole("dialog", { name: "比較時点のソース" }),
  );
  expect(
    afterSource.getByText("改行コード LF, CR · 末尾に改行なし"),
  ).toBeTruthy();
  await user.click(afterSource.getByText("閉じる", { selector: "button" }));
  await user.clear(dialog.getByRole("textbox", { name: "SQL ルート" }));
  expect(
    dialog.queryByRole("region", { name: "移行ファイルの差分" }),
  ).toBeNull();
});

it("取消を表示して閉じられる", async () => {
  vi.stubGlobal("grove", {
    invoke: vi.fn().mockResolvedValue({ kind: "cancelled" }),
  });
  const user = userEvent.setup();
  render(<FlywayReview session="review" base={base} />);
  const dialog = await fillRoots(user);
  expect((await dialog.findByRole("status")).textContent).toBe(
    "比較を中止しました。",
  );
  await user.click(dialog.getByText("閉じる", { selector: "button" }));
  expect(screen.queryByRole("dialog", { name: title })).toBeNull();
});

it.each([
  [
    "17個",
    Array.from({ length: 17 }, (_, index) => `db${index}`).join("\n"),
    "SQL ルートは最大16個",
  ],
  ["末尾の区切り", "db/", "1行目"],
  ["相対記号", "db\n\n./db", "3行目"],
  ["親ディレクトリー", "db/../sql", "1行目"],
  ["Git 管理ディレクトリー", "db/.GiT/sql", "1行目"],
  ["制御文字", "db\u0001", "1行目"],
  ["上限を超える長さ", "x".repeat(1025), "1024文字"],
])(
  "%s を入力すると該当箇所を示し、修正したパスで比較できる",
  async (_case, locations, message) => {
    const invoke = vi.fn().mockResolvedValue(noChanges);
    vi.stubGlobal("grove", { invoke });
    const user = userEvent.setup();
    render(<FlywayReview session="review" base={base} />);
    await user.click(screen.getByRole("button", { name: title }));
    const dialog = within(screen.getByRole("dialog", { name: title }));
    const field = dialog.getByRole("textbox", { name: "SQL ルート" });
    const compare = dialog.getByRole("button", { name: "比較する" });
    fireEvent.change(field, { target: { value: locations } });
    await user.click(compare);
    expect((await dialog.findByRole("alert")).textContent).toContain(message);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: ".\n .sql group " } });
    expect(dialog.queryByRole("alert")).toBeNull();
    await user.click(compare);
    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      "compareFlywayMigrations",
      "review",
      { base, roots: [".", " .sql group "] },
      expect.any(String),
    );
  },
);
