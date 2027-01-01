import { gitRevisionText } from "../../../test/fixtures/gitRevisionText.ts";
// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { deferred } from "../../../test/deferred.ts";
import type { ReadOnlyDiff } from "../editor/ReadOnlyDiff.tsx";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ExclusiveCommits } from "./ExclusiveCommits.tsx";

vi.mock("monaco-editor/nls/lang/ja.js", () => ({}));
vi.mock("../editor/monaco.ts", () => ({ language: () => "plaintext" }));
vi.mock("../editor/ReadOnlyDiff.tsx", () => ({
  ReadOnlyDiff: ({
    before,
    after,
    originalLabel,
    modifiedLabel,
  }: ComponentProps<typeof ReadOnlyDiff>) => (
    <>
      <pre aria-label={originalLabel}>{before}</pre>
      <pre aria-label={modifiedLabel}>{after}</pre>
    </>
  ),
}));

const baseRef = "refs/heads/main";
const targetRef = "refs/heads/topic";
const base = "a".repeat(40);
const target = "b".repeat(40);
const targetCommit = {
  id: target,
  subject: "対象ブランチの最新変更",
  author: "Haru",
  authorEmail: "haru@example.org",
  date: "2026-12-01T10:15:00Z",
};

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
    close(this: HTMLDialogElement) {
      this.removeAttribute("open");
    },
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
  localStorage.removeItem("grove.locale");
});

function open() {
  render(
    <ExclusiveCommits
      session="review"
      before={baseRef}
      after={targetRef}
      close={vi.fn()}
    />,
  );
  return within(screen.getByRole("dialog", { name: "片側だけのコミット" }));
}

it("開いたときは比較先だけのコミットと比較に使った完全な ID を表示する", async () => {
  const invoke = vi.fn(async (method: string, ..._args: unknown[]) => {
    if (method === "gitExclusiveCommits")
      return {
        before: base,
        after: target,
        commits: [targetCommit],
        shallow: false,
        next: null,
      };
    if (method === "gitCommitHistoryCancel") return;
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const view = open();
  expect(
    await view.findByRole("button", { name: /対象ブランチの最新変更/ }),
  ).toBeDefined();
  expect(view.getByText("main")).toBeDefined();
  expect(view.getByText("topic")).toBeDefined();
  expect(view.getByText("比較先からのみたどれるコミット")).toBeDefined();
  expect(view.getByText(base)).toBeDefined();
  expect(view.getByText(target)).toBeDefined();
  expect(invoke).toHaveBeenCalledWith(
    "gitExclusiveCommits",
    "review",
    baseRef,
    targetRef,
    "after",
    null,
    expect.any(String),
  );
});

it("ページを追加して反対側へ切り替えるときは同じ ID を使い、再比較で参照を解決し直す", async () => {
  const cursor = {
    position: 150,
    boundary: "f".repeat(40),
    prefix: "0".repeat(64),
  };
  const older = {
    ...targetCommit,
    id: "c".repeat(40),
    subject: "対象ブランチの以前の変更",
  };
  const baseCommit = {
    ...targetCommit,
    id: base,
    subject: "基準ブランチの変更",
  };
  const newBase = "d".repeat(40);
  const baseAfterRefresh = {
    ...baseCommit,
    id: newBase,
    subject: "基準ブランチの新しい変更",
  };
  const invoke = vi.fn(async (method: string, ...args: unknown[]) => {
    if (method === "gitCommitHistoryCancel") return;
    if (method !== "gitExclusiveCommits") throw Error(method);
    const [, before, , side, next] = args;
    if (side === "before")
      return {
        before: before === baseRef ? newBase : base,
        after: target,
        commits: [before === baseRef ? baseAfterRefresh : baseCommit],
        shallow: false,
        next: null,
      };
    return {
      before: base,
      after: target,
      commits: [next ? older : targetCommit],
      shallow: false,
      next: next ? null : cursor,
    };
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  const view = open();
  await user.click(
    await view.findByRole("button", { name: "次の150件を表示" }),
  );
  const olderCommit = await view.findByRole("button", {
    name: /対象ブランチの以前の変更/,
  });
  expect(document.activeElement).toBe(olderCommit);
  expect(
    view.getByRole("button", { name: /対象ブランチの最新変更/ }),
  ).toBeDefined();
  await user.click(view.getByRole("button", { name: "比較元のみ" }));
  expect(
    await view.findByRole("button", { name: /基準ブランチの変更/ }),
  ).toBeDefined();
  expect(
    view.getByRole("button", { name: "比較元のみ", pressed: true }),
  ).toBeDefined();
  expect(view.queryByRole("button", { name: /対象ブランチの/ })).toBeNull();
  await user.click(view.getByRole("button", { name: "再比較" }));
  expect(
    await view.findByRole("button", { name: /基準ブランチの新しい変更/ }),
  ).toBeDefined();
  expect(view.getByText(newBase)).toBeDefined();
  expect(
    invoke.mock.calls
      .filter(([method]) => method === "gitExclusiveCommits")
      .map((call) => call.slice(1, 6)),
  ).toEqual([
    ["review", baseRef, targetRef, "after", null],
    ["review", base, target, "after", cursor],
    ["review", base, target, "before", null],
    ["review", baseRef, targetRef, "before", null],
  ]);
});

it("選んだコミットと第一親の差分を確認して一覧の同じ行にキーボードで戻る", async () => {
  const parent = "f".repeat(40);
  const path = "src/settings.ts";
  const invoke = vi.fn(async (method: string, ..._args: unknown[]) => {
    if (method === "gitExclusiveCommits")
      return {
        before: base,
        after: target,
        commits: [targetCommit],
        shallow: false,
        next: null,
      };
    if (method === "gitCommitHistoryChanges")
      return {
        kind: "comparison",
        root: false,
        parentCount: 1,
        before: parent,
        after: target,
        files: [{ path, oldPath: path, status: "M" }],
      };
    if (method === "gitRevisionContents")
      return gitRevisionText("first parent\n", "the selected commit\n");
    if (method === "gitCommitHistoryCancel") return;
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  const view = open();
  const row = await view.findByRole("button", {
    name: /対象ブランチの最新変更/,
  });
  row.focus();
  await user.keyboard("{Enter}");
  const heading = view.getByRole("heading", { name: "対象ブランチの最新変更" });
  expect(document.activeElement).toBe(heading);
  expect((await view.findByLabelText("変更後の本文")).textContent).toBe(
    "the selected commit\n",
  );
  expect(invoke).toHaveBeenCalledWith(
    "gitRevisionContents",
    "review",
    parent,
    target,
    path,
    path,
    expect.any(String),
  );
  view.getByRole("button", { name: "履歴に戻る" }).focus();
  await user.keyboard("{Enter}");
  expect(document.activeElement).toBe(
    view.getByRole("button", { name: /対象ブランチの最新変更/ }),
  );
  expect(
    invoke.mock.calls.filter(([name]) => name === "gitExclusiveCommits"),
  ).toHaveLength(1);
});

it("読み込み中は重ねて取得せず、中止してから届いた応答を表示しない", async () => {
  const cursor = {
    position: 150,
    boundary: "f".repeat(40),
    prefix: "0".repeat(64),
  };
  const page = {
    before: base,
    after: target,
    commits: [targetCommit],
    shallow: false,
    next: cursor,
  };
  const late = deferred<typeof page>();
  const left = { ...targetCommit, id: base, subject: "比較元の変更" };
  const invoke = vi.fn(async (method: string, ...args: unknown[]) => {
    if (method === "gitCommitHistoryCancel") return;
    if (method !== "gitExclusiveCommits") throw Error(method);
    if (args[4]) return late.promise;
    return args[3] === "after"
      ? page
      : { ...page, commits: [left], next: null };
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  const view = open();
  const next = await view.findByRole("button", { name: "次の150件を表示" });
  await user.dblClick(next);
  const switchSide = view.getByRole("button", { name: "比較元のみ" });
  expect(switchSide.getAttribute("aria-disabled")).toBe("true");
  await user.click(switchSide);
  const row = view.getByRole("button", { name: /対象ブランチの最新変更/ });
  expect(row.getAttribute("aria-disabled")).toBe("true");
  await user.click(row);
  expect(invoke.mock.calls.map(([method]) => method)).toEqual([
    "gitExclusiveCommits",
    "gitExclusiveCommits",
  ]);
  await user.click(view.getByRole("button", { name: "読み込みを中止" }));
  expect(invoke).toHaveBeenCalledWith(
    "gitCommitHistoryCancel",
    "review",
    invoke.mock.calls[1]?.[6],
  );
  expect(view.getByRole("button", { name: "再試行" })).toBe(
    document.activeElement,
  );
  await user.click(switchSide);
  expect(
    await view.findByRole("button", { name: /比較元の変更/ }),
  ).toBeDefined();
  await act(() =>
    late.resolve({
      ...page,
      commits: [{ ...targetCommit, id: "d".repeat(40), subject: "遅れた応答" }],
    }),
  );
  expect(view.queryByRole("button", { name: /遅れた応答/ })).toBeNull();
  expect(view.getByRole("button", { name: /比較元の変更/ })).toBeDefined();
});

it("続きの取得に失敗したときは表示済みのコミットを保ち、同じ ID とカーソルで再試行する", async () => {
  const cursor = {
    position: 150,
    boundary: "f".repeat(40),
    prefix: "0".repeat(64),
  };
  const page = {
    before: base,
    after: target,
    commits: [targetCommit],
    shallow: false,
    next: cursor,
  };
  const older = { ...targetCommit, id: "c".repeat(40), subject: "以前の変更" };
  let appendAttempts = 0;
  const invoke = vi.fn(async (method: string, ...args: unknown[]) => {
    if (method === "gitCommitHistoryCancel") return;
    if (method !== "gitExclusiveCommits") throw Error(method);
    if (!args[4]) return page;
    if (++appendAttempts === 1) throw Error("object unavailable");
    return { ...page, commits: [older], next: null };
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  const view = open();
  await user.click(
    await view.findByRole("button", { name: "次の150件を表示" }),
  );
  expect((await view.findByRole("alert")).textContent).toContain(
    "コミットを取得できませんでした",
  );
  expect(
    view.getByRole("button", { name: /対象ブランチの最新変更/ }),
  ).toBeDefined();
  const retry = view.getByRole("button", { name: "再試行" });
  expect(document.activeElement).toBe(retry);
  await user.click(retry);
  expect(await view.findByRole("button", { name: /以前の変更/ })).toBeDefined();
  const appends = invoke.mock.calls.filter(
    ([method, , , , , next]) =>
      method === "gitExclusiveCommits" && next === cursor,
  );
  expect(appends.map((call) => call.slice(1, 6))).toEqual([
    ["review", base, target, "after", cursor],
    ["review", base, target, "after", cursor],
  ]);
  expect(appends[0]?.[6]).not.toBe(appends[1]?.[6]);
});

it("浅いクローンで一覧の途中の履歴が変わったら追記を止め、再比較後は空の一覧を知らせる", async () => {
  const cursor = {
    position: 150,
    boundary: "f".repeat(40),
    prefix: "0".repeat(64),
  };
  const page = {
    before: base,
    after: target,
    commits: [targetCommit],
    shallow: true,
    next: cursor,
  };
  let firstPage = true;
  const invoke = vi.fn(async (method: string, ...args: unknown[]) => {
    if (method === "gitCommitHistoryCancel") return;
    if (method !== "gitExclusiveCommits") throw Error(method);
    if (args[4]) return { ...page, commits: [], next: null, changed: true };
    if (firstPage) {
      firstPage = false;
      return page;
    }
    return { ...page, commits: [], shallow: false, next: null };
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  const view = open();
  expect(await view.findByText(/浅いクローンのため/)).toBeDefined();
  await user.click(view.getByRole("button", { name: "次の150件を表示" }));
  expect((await view.findByRole("alert")).textContent).toContain(
    "履歴が変わりました",
  );
  expect(
    view.queryByRole("button", { name: /対象ブランチの最新変更/ }),
  ).toBeNull();
  expect(view.queryByRole("button", { name: "次の150件を表示" })).toBeNull();
  expect(view.queryByText("比較先だけにあるコミットはありません。")).toBeNull();
  const compare = view.getByRole("button", { name: "再比較" });
  expect(document.activeElement).toBe(compare);
  await user.click(compare);
  expect(
    await view.findByText("比較先だけにあるコミットはありません。"),
  ).toBeDefined();
  expect(view.queryByRole("alert")).toBeNull();
  expect(view.queryByText(/浅いクローンのため/)).toBeNull();
  expect(invoke.mock.calls.at(-1)).toEqual([
    "gitExclusiveCommits",
    "review",
    baseRef,
    targetRef,
    "after",
    null,
    expect.any(String),
  ]);
});

it("英語の比較画面を閉じて開き直すと、閉じた画面の応答を無視する", async () => {
  localStorage.setItem("grove.locale", "en");
  vi.resetModules();
  const { ExclusiveCommits: EnglishExclusiveCommits } =
    await import("./ExclusiveCommits.tsx");
  const page = {
    before: base,
    after: target,
    commits: [targetCommit],
    shallow: false,
    next: null,
  };
  const late = deferred<typeof page>();
  const invoke = vi.fn(async (method: string, ...args: unknown[]) => {
    if (method === "gitCommitHistoryCancel") return;
    if (method !== "gitExclusiveCommits") throw Error(method);
    if (args[0] === "first") return late.promise;
    return { ...page, commits: [] };
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  const first = render(
    <EnglishExclusiveCommits
      session="first"
      before="HEAD"
      after={target}
      close={() => first.unmount()}
    />,
  );
  const firstDialog = within(
    screen.getByRole("dialog", { name: "Unique commits" }),
  );
  expect(firstDialog.getByText("HEAD")).toBeDefined();
  expect(
    firstDialog.getByText("Commits reachable only from the target"),
  ).toBeDefined();
  await user.click(firstDialog.getByText("Close", { selector: "button" }));
  expect(invoke).toHaveBeenCalledWith(
    "gitCommitHistoryCancel",
    "first",
    invoke.mock.calls[0]?.[6],
  );
  render(
    <EnglishExclusiveCommits
      session="second"
      before="HEAD"
      after={target}
      close={vi.fn()}
    />,
  );
  const secondDialog = within(
    screen.getByRole("dialog", { name: "Unique commits" }),
  );
  expect(
    await secondDialog.findByText("No commits are unique to the target."),
  ).toBeDefined();
  expect(secondDialog.getAllByText(target)).toHaveLength(1);
  await act(() => late.resolve(page));
  expect(
    secondDialog.queryByRole("button", { name: /対象ブランチの最新変更/ }),
  ).toBeNull();
  expect(
    secondDialog.getByText("No commits are unique to the target."),
  ).toBeDefined();
});
