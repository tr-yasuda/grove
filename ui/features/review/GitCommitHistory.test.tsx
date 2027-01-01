import { gitRevisionText } from "../../../test/fixtures/gitRevisionText.ts";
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
import type { ComponentProps } from "react";
import type { Api } from "../../../src/service.ts";
import { deferred } from "../../../test/deferred.ts";
import { FileHistory } from "../editor/FileHistory.tsx";
import type { ReadOnlyDiff } from "../editor/ReadOnlyDiff.tsx";
import { GitRevisionComparison } from "./GitRevisionComparison.tsx";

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

type History = Awaited<ReturnType<Api["gitCommitHistory"]>>;
type Changes = Awaited<ReturnType<Api["gitCommitHistoryChanges"]>>;
const parent = "a".repeat(40);
const head = "b".repeat(40);
const rootTree = "c".repeat(40);
const other = "d".repeat(40);
const older = {
  id: parent,
  author: "Mika",
  authorEmail: "mika@example.org",
  subject: "初期設定",
  date: "2026-11-01T10:15:00Z",
};
const newest = {
  id: head,
  author: "Haru",
  authorEmail: "haru@example.org",
  subject: "更新した設定",
  date: "2026-12-01T10:15:00Z",
};
const history = {
  tip: head,
  commits: [newest, older],
  shallow: false,
  limited: false,
} satisfies History;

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

async function openHistory(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "コミット履歴" }));
  return screen.getByRole("dialog", { name: "コミット履歴" });
}

async function openCodeSearch(
  view: ReturnType<typeof within>,
  user: ReturnType<typeof userEvent.setup>,
) {
  await user.click(
    await view.findByRole("button", { name: "コードの変更を検索" }),
  );
  return view.getByRole("textbox", { name: "コードの文字列" });
}

function compareCommits() {
  return (
    <GitRevisionComparison
      sessionName="Review"
      openSession={vi.fn()}
      openRecovery={vi.fn()}
      session="review"
      base={parent}
      repository="/repo"
      close={vi.fn()}
    />
  );
}

it("コミット比較で選んだ起点から履歴を検索し、第一親との差分を確認して一覧へ戻る", async () => {
  const loaded = deferred<History>();
  const changes = deferred<Changes>();
  const invoke = vi.fn(async (method: string, ...args: unknown[]) => {
    if (method === "gitRevisionRefs" || method === "gitCommitHistoryRefs")
      return ["refs/heads/release", "refs/tags/v1"];
    if (method === "gitCommitHistory") return loaded.promise;
    if (method === "gitCommitHistoryChanges") return changes.promise;
    if (method === "gitRevisionContents")
      return gitRevisionText("default = off\n", "default = on\n");
    if (method === "gitCommitHistoryCancel") return;
    throw Error(method + " " + args.join(" "));
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(compareCommits());
  const target = screen.getByRole("combobox", { name: "比較先" });
  await within(target).findByRole("option", { name: "release" });
  await user.selectOptions(target, "refs/heads/release");
  const dialog = await openHistory(user);
  const historyView = within(dialog);
  expect(historyView.getByRole("status").textContent).toBe("履歴を読み込み中…");
  expect(
    historyView.getByRole<HTMLSelectElement>("combobox", { name: "履歴の起点" })
      .value,
  ).toBe("refs/heads/release");
  expect(invoke).toHaveBeenCalledWith(
    "gitCommitHistory",
    "review",
    "refs/heads/release",
    null,
    expect.any(String),
  );
  const ancestors = Array.from({ length: 148 }, (_, index) => ({
    ...older,
    id: (index + 1).toString(16).padStart(40, "0"),
    author: "Yui",
    subject: "以前の更新 " + (index + 1),
  }));
  await act(() =>
    loaded.resolve({
      ...history,
      limited: true,
      commits: [...history.commits, ...ancestors],
    }),
  );
  expect(historyView.getByText(head)).toBeDefined();
  expect(
    historyView.getByText(
      "直近の 150 件を表示しています。以前のコミットは履歴全体から検索できます。",
    ),
  ).toBeDefined();
  const search = historyView.getByRole<HTMLInputElement>("textbox", {
    name: "表示中のコミットを検索",
  });
  await user.type(search, "haru  更新した");
  expect(historyView.queryByRole("button", { name: /初期設定/ })).toBeNull();
  expect(
    historyView.getByRole("button", { name: /更新した設定/ }),
  ).toBeDefined();
  await user.clear(search);
  await user.type(search, parent.slice(0, 8).toUpperCase());
  expect(historyView.getByRole("button", { name: /初期設定/ })).toBeDefined();
  expect(
    historyView.queryByRole("button", { name: /更新した設定/ }),
  ).toBeNull();
  await user.clear(search);
  await user.type(search, "ない件名");
  expect(
    historyView.getByText("検索条件に一致するコミットはありません。"),
  ).toBeDefined();
  await user.clear(search);
  await user.type(search, "Haru");
  await user.click(historyView.getByRole("button", { name: /更新した設定/ }));
  const heading = historyView.getByRole("heading", { name: "更新した設定" });
  expect(document.activeElement).toBe(heading);
  expect(historyView.getByText("差分を読み込み中…")).toBeDefined();
  expect(invoke).toHaveBeenCalledWith(
    "gitCommitHistoryChanges",
    "review",
    head,
    expect.any(String),
  );
  await act(() =>
    changes.resolve({
      kind: "comparison",
      root: false,
      parentCount: 1,
      before: parent,
      after: head,
      files: [{ path: "settings.ts", oldPath: "settings.ts", status: "M" }],
    }),
  );
  expect(historyView.getByText("第一親")).toBeDefined();
  expect(historyView.getByText(parent)).toBeDefined();
  expect((await historyView.findByLabelText("変更後の本文")).textContent).toBe(
    "default = on\n",
  );
  expect(historyView.getByLabelText("変更前の本文").textContent).toBe(
    "default = off\n",
  );
  expect(invoke).toHaveBeenCalledWith(
    "gitRevisionContents",
    "review",
    parent,
    head,
    "settings.ts",
    "settings.ts",
    expect.any(String),
  );
  await user.click(historyView.getByRole("button", { name: "履歴に戻る" }));
  expect(
    historyView.getByRole<HTMLInputElement>("textbox", {
      name: "表示中のコミットを検索",
    }).value,
  ).toBe("Haru");
  expect(document.activeElement).toBe(
    historyView.getByRole("button", { name: /更新した設定/ }),
  );
  await user.click(historyView.getByText("閉じる", { selector: "button" }));
  expect(screen.queryByRole("dialog", { name: "コミット履歴" })).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "コミット履歴" }),
  );
  expect(
    screen.getByRole<HTMLSelectElement>("combobox", { name: "比較先" }).value,
  ).toBe("refs/heads/release");
});

it("表示外のコミットを著者のメールで探し、絞り込みを保って差分から戻る", async () => {
  const archived = {
    ...older,
    id: other,
    subject: "最初の料金",
    authorEmail: "former@example.org",
  };
  const invoke = vi.fn(async (method: string, ..._args: unknown[]) => {
    if (method === "gitRevisionRefs" || method === "gitCommitHistoryRefs")
      return [];
    if (method === "gitCommitHistory") return { ...history, limited: true };
    if (method === "gitCommitHistorySearch")
      return { commits: [archived], shallow: false, next: null };
    if (method === "gitCommitHistoryChanges")
      return {
        kind: "comparison",
        root: true,
        parentCount: 0,
        before: rootTree,
        after: other,
        files: [],
      } satisfies Changes;
    if (method === "gitCommitHistoryCancel") return;
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(compareCommits());
  const view = within(await openHistory(user));
  await user.type(
    await view.findByRole("textbox", { name: "表示中のコミットを検索" }),
    "最初の料金",
  );
  const authorLabel = "著者名またはメールで絞り込む";
  await user.type(view.getByRole("textbox", { name: authorLabel }), "former@");
  expect(view.queryByRole("button", { name: /最初の料金/ })).toBeNull();
  await user.click(view.getByRole("button", { name: "履歴全体を検索" }));
  expect(invoke).toHaveBeenCalledWith(
    "gitCommitHistorySearch",
    "review",
    { tip: head, path: null, query: "最初の料金", author: "former@" },
    null,
    expect.any(String),
  );
  const result = await view.findByRole("button", { name: /最初の料金/ });
  expect(result.textContent).toContain("former@example.org");
  await user.click(result);
  expect(await view.findByText("比較元は空のツリー")).toBeDefined();
  await user.click(view.getByRole("button", { name: "履歴に戻る" }));
  expect(
    view.getByRole<HTMLInputElement>("textbox", { name: authorLabel }).value,
  ).toBe("former@");
  expect(document.activeElement).toBe(
    view.getByRole("button", { name: /最初の料金/ }),
  );
});

it("空白を含むコードを他の条件と組み合わせて探し、一致したファイルの差分を開く", async () => {
  const path = "src/prices.ts";
  const invoke = vi.fn(async (method: string, ..._args: unknown[]) => {
    if (method === "gitRevisionRefs" || method === "gitCommitHistoryRefs")
      return [];
    if (method === "gitCommitHistory") return history;
    if (method === "gitCommitHistorySearch")
      return { commits: [older], shallow: false, next: null };
    if (method === "gitCommitHistoryChanges")
      return {
        kind: "comparison",
        root: false,
        parentCount: 1,
        before: rootTree,
        after: parent,
        files: [
          { path: "README.md", oldPath: "README.md", status: "M" },
          { path, oldPath: path, status: "M" },
        ],
        matchingPaths: [path],
      } satisfies Changes;
    if (method === "gitRevisionContents")
      return gitRevisionText("cost = 0\n", "  cost = 1 \n");
    if (method === "gitCommitHistoryCancel") return;
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(compareCommits());
  const view = within(await openHistory(user));
  const text = "  cost = 1 ";
  const code = { text, mode: "lines" };
  expect(view.queryByRole("textbox", { name: "コードの文字列" })).toBeNull();
  const codeField = await openCodeSearch(view, user);
  await user.type(codeField, text);
  await user.type(
    view.getByRole("textbox", { name: "表示中のコミットを検索" }),
    "設定",
  );
  await user.type(
    view.getByRole("textbox", { name: "著者名またはメールで絞り込む" }),
    "mika@",
  );
  expect(
    invoke.mock.calls.some(([name]) => name === "gitCommitHistorySearch"),
  ).toBe(false);
  await user.click(view.getByRole("button", { name: "履歴全体を検索" }));
  expect(invoke).toHaveBeenCalledWith(
    "gitCommitHistorySearch",
    "review",
    { tip: head, path: null, query: "設定", author: "mika@", code },
    null,
    expect.any(String),
  );
  expect(view.queryByRole("textbox", { name: "コードの文字列" })).toBeNull();
  const draft = await openCodeSearch(view, user);
  await user.clear(draft);
  await user.type(draft, "別の文字列");
  await user.click(view.getByRole("button", { name: "コードの変更を検索" }));
  expect(
    view.getByText("入力したコード条件は次の検索に適用します。"),
  ).toBeDefined();
  await user.click(await view.findByRole("button", { name: /初期設定/ }));
  expect(invoke).toHaveBeenCalledWith(
    "gitCommitHistoryChanges",
    "review",
    parent,
    expect.any(String),
    code,
  );
  expect((await view.findByLabelText("変更後の本文")).textContent).toBe(
    "  cost = 1 \n",
  );
  expect(invoke).toHaveBeenCalledWith(
    "gitRevisionContents",
    "review",
    rootTree,
    parent,
    path,
    path,
    expect.any(String),
  );
  const changedFile = within(
    view.getByRole("combobox", { name: "変更ファイル" }),
  );
  expect(changedFile.queryByRole("option", { name: /README/ })).toBeNull();
  await user.click(
    view.getByRole("checkbox", { name: "コード検索に一致したファイルのみ" }),
  );
  expect(changedFile.getByRole("option", { name: /README/ })).toBeDefined();
});

it.each([
  {
    caseName: "一致ファイルを確認できないとき",
    matchingUnsupportedLabels: [],
    expectedMessage: /一致したファイルを再確認できませんでした/,
  },
  {
    caseName: "UTF-8で読めないパスだけが一致するとき",
    matchingUnsupportedLabels: ["src/bad-\\xff"],
    expectedMessage: /UTF-8 で読めないパスは操作できません/,
  },
])(
  "$caseName、無関係な変更を自動で開かない",
  async ({ matchingUnsupportedLabels, expectedMessage }) => {
    const invoke = vi.fn(async (method: string, ..._args: unknown[]) => {
      if (method === "gitRevisionRefs" || method === "gitCommitHistoryRefs")
        return [];
      if (method === "gitCommitHistory") return history;
      if (method === "gitCommitHistorySearch")
        return { commits: [older], shallow: false, next: null };
      if (method === "gitCommitHistoryChanges")
        return {
          kind: "comparison",
          root: false,
          parentCount: 1,
          before: rootTree,
          after: parent,
          files: [
            { path: "README.md", oldPath: "README.md", status: "M" },
            {
              path: "",
              oldPath: "",
              status: "M",
              unsupportedLabel: "src/bad-\\xff",
            },
          ],
          matchingPaths: [],
          matchingUnsupportedLabels,
        } satisfies Changes;
      if (method === "gitRevisionContents")
        return gitRevisionText(null, "README");
      if (method === "gitCommitHistoryCancel") return;
      throw Error(method);
    });
    vi.stubGlobal("grove", { invoke });
    const user = userEvent.setup();
    render(compareCommits());
    const view = within(await openHistory(user));
    await user.type(await openCodeSearch(view, user), "cost");
    await user.click(view.getByRole("button", { name: "履歴全体を検索" }));
    await user.click(await view.findByRole("button", { name: /初期設定/ }));
    expect(await view.findByText(expectedMessage)).toBeDefined();
    expect(view.queryAllByText("src/bad-\\xff")).toHaveLength(
      matchingUnsupportedLabels.length,
    );
    expect(view.queryByRole("combobox", { name: "変更ファイル" })).toBeNull();
    expect(
      invoke.mock.calls.some(([name]) => name === "gitRevisionContents"),
    ).toBe(false);
    await user.click(
      view.getByRole("checkbox", { name: "コード検索に一致したファイルのみ" }),
    );
    expect((await view.findByLabelText("変更後の本文")).textContent).toBe(
      "README",
    );
  },
);

it("出現数で検索し、浅い履歴の境界と、中止・失敗後に再開できる条件を表示する", async () => {
  const next = { position: 151, boundary: other, prefix: "e".repeat(64) };
  type Page = Awaited<ReturnType<Api["gitCommitHistorySearch"]>>;
  const abandoned = deferred<Page>();
  let trailingReads = 0;
  const invoke = vi.fn(async (method: string, ...args: unknown[]) => {
    if (method === "gitRevisionRefs" || method === "gitCommitHistoryRefs")
      return [];
    if (method === "gitCommitHistory") return { ...history, shallow: true };
    if (method === "gitCommitHistorySearch") {
      if (args[2] === null)
        return { commits: [newest], next, shallow: true } satisfies Page;
      trailingReads++;
      if (trailingReads === 1) return abandoned.promise;
      if (trailingReads === 2) throw Error("read failed");
      return { commits: [older], next: null, shallow: true } satisfies Page;
    }
    if (method === "gitCommitHistoryCancel") return;
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(compareCommits());
  const view = within(await openHistory(user));
  const codeField = await openCodeSearch(view, user);
  const codeMode = view.getByRole("combobox", { name: "一致条件" });
  await user.selectOptions(codeMode, "count");
  await user.type(codeField, "check() ");
  await user.type(view.getByLabelText("開始日"), "2026-10-01");
  await user.click(view.getByRole("button", { name: "履歴全体を検索" }));
  expect(await view.findByText(/浅い履歴の境界にあるコミット/)).toBeDefined();
  expect(view.queryByRole("button", { name: /初期設定/ })).toBeNull();
  const draft = await openCodeSearch(view, user);
  await user.clear(draft);
  await user.type(draft, "retry()");
  await user.selectOptions(
    view.getByRole("combobox", { name: "一致条件" }),
    "lines",
  );
  expect(view.getByText(/^適用したコード検索/).textContent).toContain(
    "ファイルごとの出現数が変わる check() ",
  );
  const showMore = view.getByRole("button", { name: "次の150件を表示" });
  await user.click(showMore);
  const read = invoke.mock.calls.at(-1);
  expect(read).toEqual([
    "gitCommitHistorySearch",
    "review",
    {
      tip: head,
      path: null,
      query: "",
      author: "",
      code: { text: "check() ", mode: "count" },
      dates: {
        from: "2026-10-01",
        through: "",
        timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    },
    next,
    expect.any(String),
  ]);
  await user.click(view.getByRole("button", { name: "検索を中止" }));
  expect(invoke).toHaveBeenCalledWith(
    "gitCommitHistoryCancel",
    "review",
    read?.at(-1),
  );
  await act(() =>
    abandoned.resolve({ commits: [older], next: null, shallow: true }),
  );
  expect(view.queryByRole("button", { name: /初期設定/ })).toBeNull();
  await user.click(showMore);
  const issue = await view.findByRole("alert");
  expect(issue.textContent).toContain("時間の上限");
  expect(issue.textContent).toContain("ローカル");
  expect(view.getByRole("button", { name: /更新した設定/ })).toBeDefined();
  await user.click(showMore);
  expect(document.activeElement).toBe(
    await view.findByRole("button", { name: /初期設定/ }),
  );
  expect(view.queryByRole("alert")).toBeNull();
});

it("複数行と256 UTF-16単位を超える入力を送らず、上限ちょうどならEnterで検索する", async () => {
  const invoke = vi.fn(async (method: string, ..._args: unknown[]) => {
    if (method === "gitRevisionRefs" || method === "gitCommitHistoryRefs")
      return [];
    if (method === "gitCommitHistory") return history;
    if (method === "gitCommitHistorySearch")
      return { commits: [], shallow: false, next: null };
    if (method === "gitCommitHistoryCancel") return;
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(compareCommits());
  const view = within(await openHistory(user));
  const code = await openCodeSearch(view, user);
  const submit = view.getByRole("button", { name: "履歴全体を検索" });
  await user.click(code);
  await user.paste("return\nvalue");
  expect(view.getByRole("alert").textContent).toContain("1行");
  await user.click(submit);
  expect(
    invoke.mock.calls.some(([name]) => name === "gitCommitHistorySearch"),
  ).toBe(false);
  const limit = "🙂".repeat(128);
  await user.clear(code);
  await user.paste(limit + "x");
  expect(view.getByRole("alert").textContent).toContain("256");
  await user.click(submit);
  expect(
    invoke.mock.calls.some(([name]) => name === "gitCommitHistorySearch"),
  ).toBe(false);
  await user.clear(code);
  await user.paste(limit);
  fireEvent.keyDown(code, { key: "Enter", isComposing: true });
  expect(
    invoke.mock.calls.some(([name]) => name === "gitCommitHistorySearch"),
  ).toBe(false);
  await user.keyboard("{Enter}");
  expect(view.queryByRole("alert")).toBeNull();
  expect(document.activeElement).toBe(submit);
  expect(invoke).toHaveBeenCalledWith(
    "gitCommitHistorySearch",
    "review",
    expect.objectContaining({ code: { text: limit, mode: "lines" } }),
    null,
    expect.any(String),
  );
});

it("ページ取得の中止と失敗で結果を保ち、確定した条件の続きから取得する", async () => {
  const next = { position: 151, boundary: other, prefix: "e".repeat(64) };
  const replacement = { ...older, id: other, subject: "最初の結果" };
  const later = { ...older, id: rootTree, subject: "追加された結果" };
  type Page = Awaited<ReturnType<Api["gitCommitHistorySearch"]>>;
  const abandoned = deferred<Page>();
  let trailingReads = 0;
  const invoke = vi.fn(async (method: string, ...args: unknown[]) => {
    if (method === "gitRevisionRefs" || method === "gitCommitHistoryRefs")
      return [];
    if (method === "gitCommitHistory") return history;
    if (method === "gitCommitHistorySearch") {
      if (args[2] === null)
        return { commits: [replacement], next, shallow: false } satisfies Page;
      trailingReads++;
      if (trailingReads === 1) return abandoned.promise;
      if (trailingReads === 2) throw Error("read failed");
      return { commits: [later], next: null, shallow: false } satisfies Page;
    }
    if (method === "gitCommitHistoryCancel") return;
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(compareCommits());
  const view = within(await openHistory(user));
  const initialSearch = await view.findByRole("textbox", {
    name: "表示中のコミットを検索",
  });
  await user.type(initialSearch, "結果{Enter}");
  await view.findByRole("button", { name: /最初の結果/ });
  const input = view.getByRole("textbox", { name: "コミットを検索" });
  await user.clear(input);
  await user.type(input, "別の条件");
  const showMore = view.getByRole("button", { name: "次の150件を表示" });
  await user.click(showMore);
  const trailingCall = invoke.mock.calls.at(-1);
  expect(trailingCall).toEqual([
    "gitCommitHistorySearch",
    "review",
    { tip: head, path: null, query: "結果", author: "" },
    next,
    expect.any(String),
  ]);
  const through = view.getByLabelText("終了日");
  await user.type(view.getByLabelText("開始日"), "2024-03-01");
  await user.type(through, "2024-02-01");
  await user.click(view.getByRole("button", { name: "検索を中止" }));
  expect(document.activeElement).toBe(
    view.getByRole("button", { name: "履歴全体を検索" }),
  );
  await user.clear(through);
  expect(invoke).toHaveBeenCalledWith(
    "gitCommitHistoryCancel",
    "review",
    trailingCall?.at(-1),
  );
  await act(() =>
    abandoned.resolve({ commits: [later], next: null, shallow: false }),
  );
  expect(view.queryByRole("button", { name: /追加された結果/ })).toBeNull();
  await user.click(showMore);
  expect((await view.findByRole("alert")).textContent).toContain(
    "履歴を検索できませんでした",
  );
  expect(view.getByRole("button", { name: /最初の結果/ })).toBeDefined();
  await user.click(showMore);
  const added = await view.findByRole("button", { name: /追加された結果/ });
  expect(document.activeElement).toBe(added);
  expect(view.getByRole("button", { name: /最初の結果/ })).toBeDefined();
  expect(view.queryByRole("button", { name: "次の150件を表示" })).toBeNull();
  expect(view.queryByRole("alert")).toBeNull();
});

it("境界が変わったあと再検索が失敗しても、表示済みの結果から古いページを取得しない", async () => {
  const next = { position: 151, boundary: other, prefix: "e".repeat(64) };
  let searches = 0;
  const invoke = vi.fn(async (method: string, ...args: unknown[]) => {
    if (method === "gitRevisionRefs" || method === "gitCommitHistoryRefs")
      return [];
    if (method === "gitCommitHistory") return history;
    if (method === "gitCommitHistorySearch") {
      if (args[2] === next)
        return { commits: [], shallow: false, next: null, changed: true };
      if (++searches === 1) return { commits: [older], shallow: false, next };
      throw Error("read failed");
    }
    if (method === "gitCommitHistoryCancel") return;
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(compareCommits());
  const view = within(await openHistory(user));
  const fullSearch = await view.findByRole("button", {
    name: "履歴全体を検索",
  });
  await user.click(fullSearch);
  await user.click(
    await view.findByRole("button", { name: "次の150件を表示" }),
  );
  expect((await view.findByRole("alert")).textContent).toContain(
    "履歴が変わりました",
  );
  expect(view.getByRole("button", { name: /初期設定/ })).toBeDefined();
  await user.click(fullSearch);
  expect((await view.findByRole("alert")).textContent).toContain(
    "履歴を検索できませんでした",
  );
  expect(view.getByRole("button", { name: /初期設定/ })).toBeDefined();
  expect(view.queryByRole("button", { name: "次の150件を表示" })).toBeNull();
});

it.each(["完了", "失敗"])(
  "検索を中止にフォーカスして待つと、検索の%s後に履歴全体を検索へ戻る",
  async (outcome) => {
    const response = deferred<void>();
    const invoke = vi.fn(async (method: string) => {
      if (method === "gitRevisionRefs" || method === "gitCommitHistoryRefs")
        return [];
      if (method === "gitCommitHistory") return history;
      if (method === "gitCommitHistorySearch") {
        await response.promise;
        if (outcome === "失敗") throw Error("read failed");
        return { commits: [older], shallow: false, next: null };
      }
      if (method === "gitCommitHistoryCancel") return;
      throw Error(method);
    });
    vi.stubGlobal("grove", { invoke });
    const user = userEvent.setup();
    render(compareCommits());
    const view = within(await openHistory(user));
    const searchAll = await view.findByRole("button", {
      name: "履歴全体を検索",
    });
    await user.click(searchAll);
    await user.tab();
    expect(document.activeElement).toBe(
      view.getByRole("button", { name: "検索を中止" }),
    );
    await act(async () => response.resolve());
    expect(view.queryByRole("button", { name: "検索を中止" })).toBeNull();
    expect(document.activeElement).toBe(searchAll);
  },
);

it("ファイル履歴のパスを引き継ぎ、初回コミットの追加差分を確認する", async () => {
  const path = "src/settings.ts";
  const invoke = vi.fn(async (method: string) => {
    if (method === "gitCommitHistoryRefs") return [];
    if (method === "gitCommitHistory")
      return {
        tip: parent,
        commits: [{ ...older, subject: "" }],
        shallow: true,
        limited: false,
      } satisfies History;
    if (method === "gitCommitHistoryChanges")
      return {
        kind: "comparison",
        root: true,
        parentCount: 0,
        before: rootTree,
        after: parent,
        files: [
          { path, oldPath: path, status: "A" },
          { path: "README.md", oldPath: "README.md", status: "A" },
        ],
      } satisfies Changes;
    if (method === "gitRevisionContents")
      return gitRevisionText(null, "initial default\n");
    if (method === "gitCommitHistoryCancel") return;
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(
    <FileHistory
      session="review"
      path={path}
      current="unsaved draft"
      language="typescript"
      points={[]}
      close={vi.fn()}
    />,
  );
  const dialog = await openHistory(user);
  const historyView = within(dialog);
  expect(await historyView.findByText(/浅いクローンのため/)).toBeDefined();
  expect(
    historyView.getByText(/改名前のパスは別に確認してください/),
  ).toBeDefined();
  expect(historyView.getByText(path)).toBeDefined();
  expect(
    historyView.queryByRole("button", { name: "コードの変更を検索" }),
  ).toBeNull();
  expect(invoke).toHaveBeenCalledWith(
    "gitCommitHistory",
    "review",
    "HEAD",
    path,
    expect.any(String),
  );
  await user.click(historyView.getByRole("button", { name: /件名なし/ }));
  expect(historyView.getByRole("heading", { name: "件名なし" })).toBeDefined();
  expect(await historyView.findByText("比較元は空のツリー")).toBeDefined();
  const files = historyView.getByRole("combobox", { name: "変更ファイル" });
  expect(
    within(files)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["追加 · src/settings.ts"]);
  expect((await historyView.findByLabelText("変更後の本文")).textContent).toBe(
    "initial default\n",
  );
  expect(historyView.getByLabelText("比較元にファイルなし").textContent).toBe(
    "",
  );
  expect(invoke).toHaveBeenCalledWith(
    "gitRevisionContents",
    "review",
    rootTree,
    parent,
    null,
    path,
    expect.any(String),
  );
  await user.clear(
    historyView.getByRole("textbox", { name: "ファイルまたはフォルダー" }),
  );
  expect(
    within(files).getByRole("option", { name: "追加 · README.md" }),
  ).toBeDefined();
});

it("履歴と差分の取得に失敗しても起点を訂正でき、同じコミットの差分を再試行する", async () => {
  let listAttempts = 0;
  let changeAttempts = 0;
  const invoke = vi.fn(async (method: string, ..._args: unknown[]) => {
    if (method === "gitRevisionRefs") return [];
    if (method === "gitCommitHistoryRefs") throw Error("refs unavailable");
    if (method === "gitCommitHistory") {
      listAttempts += 1;
      if (listAttempts === 1) throw Error("list unavailable");
      return history;
    }
    if (method === "gitCommitHistoryChanges") {
      changeAttempts += 1;
      if (changeAttempts === 1)
        return { kind: "missing-parent", parent } satisfies Changes;
      if (changeAttempts === 2) throw Error("local object missing");
      return {
        kind: "comparison",
        root: false,
        parentCount: 1,
        before: parent,
        after: head,
        files: [],
      } satisfies Changes;
    }
    if (method === "gitCommitHistoryCancel") throw Error("connection closed");
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(compareCommits());
  const historyView = within(await openHistory(user));
  expect(
    await historyView.findByText(/ブランチとタグを取得できませんでした/),
  ).toBeDefined();
  expect((await historyView.findByRole("alert")).textContent).toContain(
    "履歴を取得できませんでした",
  );
  await user.selectOptions(
    historyView.getByRole("combobox", { name: "履歴の起点" }),
    "oid",
  );
  const load = historyView.getByRole<HTMLButtonElement>("button", {
    name: "履歴を読み込む",
  });
  expect(load.disabled).toBe(true);
  await user.type(
    historyView.getByRole("textbox", { name: "起点のコミット ID" }),
    ` ${head.slice(0, 8)} `,
  );
  await user.click(load);
  expect(invoke).toHaveBeenCalledWith(
    "gitCommitHistory",
    "review",
    head.slice(0, 8),
    null,
    expect.any(String),
  );
  await user.click(
    await historyView.findByRole("button", { name: /更新した設定/ }),
  );
  const missing = await historyView.findByRole("alert");
  expect(missing.textContent).toContain("第一親をローカルで読めない");
  expect(missing.textContent).toContain(parent);
  expect(missing.textContent).toContain(head);
  await user.click(historyView.getByRole("button", { name: "再試行" }));
  expect((await historyView.findByRole("alert")).textContent).toContain(
    "差分を取得できませんでした",
  );
  await user.click(historyView.getByRole("button", { name: "再試行" }));
  expect(
    await historyView.findByText("コミット間に差分はありません。"),
  ).toBeDefined();
  const requests = invoke.mock.calls.filter(
    ([method]) => method === "gitCommitHistoryChanges",
  );
  expect(requests.map((args) => args.slice(0, 3))).toEqual([
    ["gitCommitHistoryChanges", "review", head],
    ["gitCommitHistoryChanges", "review", head],
    ["gitCommitHistoryChanges", "review", head],
  ]);
  expect(new Set(requests.map((args) => args[3])).size).toBe(3);
});

it.each([false, true])(
  "履歴の起点を変更したら先の取得を中止し、遅れた応答を表示しない（取得エラー %s）",
  async (failed) => {
    const late = deferred<History>();
    let attempts = 0;
    const invoke = vi.fn(async (method: string, ..._args: unknown[]) => {
      if (method === "gitRevisionRefs" || method === "gitCommitHistoryRefs")
        return ["refs/tags/no-file-history"];
      if (method === "gitCommitHistory") {
        attempts += 1;
        if (attempts > 1)
          return { tip: other, commits: [], shallow: false, limited: false };
        const result = await late.promise;
        if (failed) throw Error("previous history unavailable");
        return result;
      }
      if (method === "gitCommitHistoryCancel") return;
      throw Error(method);
    });
    vi.stubGlobal("grove", { invoke });
    const user = userEvent.setup();
    render(compareCommits());
    const historyView = within(await openHistory(user));
    const choice = historyView.getByRole("combobox", { name: "履歴の起点" });
    await within(choice).findByRole("option", { name: "no-file-history" });
    expect(historyView.getByText("履歴を読み込み中…")).toBeDefined();
    const request = invoke.mock.calls.find(
      ([method]) => method === "gitCommitHistory",
    )?.[4];
    await user.selectOptions(choice, "refs/tags/no-file-history");
    await user.click(
      historyView.getByRole("button", { name: "履歴を読み込む" }),
    );
    expect(
      await historyView.findByText("この起点に該当するコミットはありません。"),
    ).toBeDefined();
    expect(invoke).toHaveBeenCalledWith(
      "gitCommitHistoryCancel",
      "review",
      request,
    );
    expect(invoke).toHaveBeenCalledWith(
      "gitCommitHistory",
      "review",
      "refs/tags/no-file-history",
      null,
      expect.any(String),
    );
    await act(() => late.resolve(history));
    expect(historyView.getByText(other)).toBeDefined();
    expect(historyView.queryByText(head)).toBeNull();
    expect(historyView.queryByRole("button", { name: /設定/ })).toBeNull();
    expect(historyView.queryByRole("alert")).toBeNull();
  },
);

it.each([false, true])(
  "差分の応答を待たず別のコミットを開くと以前の応答を表示しない（取得エラー %s）",
  async (failed) => {
    const first = deferred<Changes>();
    const invoke = vi.fn(async (method: string, ...args: unknown[]) => {
      if (method === "gitRevisionRefs" || method === "gitCommitHistoryRefs")
        return [];
      if (method === "gitCommitHistory") return history;
      if (method === "gitCommitHistoryChanges") {
        if (args[1] === parent)
          return {
            kind: "comparison",
            root: true,
            parentCount: 0,
            before: rootTree,
            after: parent,
            files: [],
          } satisfies Changes;
        const loaded = await first.promise;
        if (failed) throw Error("previous changes unavailable");
        return loaded;
      }
      if (method === "gitCommitHistoryCancel") return;
      throw Error(method);
    });
    vi.stubGlobal("grove", { invoke });
    const user = userEvent.setup();
    render(compareCommits());
    const historyView = within(await openHistory(user));
    await user.click(
      await historyView.findByRole("button", { name: /更新した設定/ }),
    );
    expect(historyView.getByText("差分を読み込み中…")).toBeDefined();
    const read = invoke.mock.calls.find(
      ([method]) => method === "gitCommitHistoryChanges",
    );
    expect(read).toEqual([
      "gitCommitHistoryChanges",
      "review",
      head,
      expect.any(String),
    ]);
    await user.click(historyView.getByRole("button", { name: "履歴に戻る" }));
    expect(invoke).toHaveBeenCalledWith(
      "gitCommitHistoryCancel",
      "review",
      read?.[3],
    );
    await user.click(historyView.getByRole("button", { name: /初期設定/ }));
    expect(await historyView.findByText("比較元は空のツリー")).toBeDefined();
    await act(() => first.resolve({ kind: "missing-parent", parent: other }));
    expect(
      historyView.getByRole("heading", { name: "初期設定" }),
    ).toBeDefined();
    expect(historyView.getByText("比較元は空のツリー")).toBeDefined();
    expect(historyView.queryByText(other)).toBeNull();
    expect(historyView.queryByRole("alert")).toBeNull();
  },
);

it.each([false, true])(
  "英語の履歴画面を閉じて開き直したときに古いブランチ取得の応答を表示しない（取得エラー %s）",
  async (failed) => {
    localStorage.setItem("grove.locale", "en");
    vi.resetModules();
    const { GitRevisionComparison: Comparison } =
      await import("./GitRevisionComparison.tsx");
    const first = deferred<string[]>();
    let refRequests = 0;
    const invoke = vi.fn(async (method: string, ..._args: unknown[]) => {
      if (method === "gitRevisionRefs") return [];
      if (method === "gitCommitHistoryRefs") {
        refRequests += 1;
        if (refRequests > 1) return ["refs/heads/new"];
        const refs = await first.promise;
        if (failed) throw Error("previous refs unavailable");
        return refs;
      }
      if (method === "gitCommitHistory") return history;
      if (method === "gitCommitHistoryCancel") return;
      throw Error(method);
    });
    vi.stubGlobal("grove", { invoke });
    const user = userEvent.setup();
    render(
      <Comparison
        sessionName="Review"
        openSession={vi.fn()}
        openRecovery={vi.fn()}
        session="review"
        base={parent}
        repository="/repo"
        close={vi.fn()}
      />,
    );
    const open = screen.getByRole("button", { name: "Commit history" });
    await user.click(open);
    const firstHistory = within(
      screen.getByRole("dialog", { name: "Commit history" }),
    );
    const read = invoke.mock.calls.find(
      ([method]) => method === "gitCommitHistoryRefs",
    );
    expect(read).toEqual([
      "gitCommitHistoryRefs",
      "review",
      expect.any(String),
    ]);
    await user.click(firstHistory.getByText("Close", { selector: "button" }));
    expect(invoke).toHaveBeenCalledWith(
      "gitCommitHistoryCancel",
      "review",
      read?.[2],
    );
    await user.click(open);
    const secondHistory = within(
      screen.getByRole("dialog", { name: "Commit history" }),
    );
    const choice = within(
      secondHistory.getByRole("combobox", { name: "History starting point" }),
    );
    expect(await choice.findByRole("option", { name: "new" })).toBeDefined();
    await act(() => first.resolve(["refs/heads/old"]));
    expect(choice.queryByRole("option", { name: "old" })).toBeNull();
    expect(
      secondHistory.queryByText(/Couldn’t load branches and tags/),
    ).toBeNull();
    expect(
      secondHistory.getByRole("button", { name: /更新した設定/ }).textContent,
    ).toContain("Haru");
    expect(
      secondHistory.queryByRole("textbox", { name: "Code text" }),
    ).toBeNull();
    await user.click(
      secondHistory.getByRole("button", { name: "Search code changes" }),
    );
    expect(
      secondHistory.getByRole("textbox", { name: "Code text" }),
    ).toBeDefined();
    expect(
      within(secondHistory.getByRole("combobox", { name: "Match condition" }))
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      "Appears in added or removed lines",
      "Occurrence count changes in a file",
    ]);
  },
);

it("著者日時の両端を含めて絞り、逆順の期間を送信せず、全履歴の適用条件を残す", async () => {
  const at = (date: string) => ({ ...older, date });
  const commits = [
    { ...at("2024-01-31T23:59:59"), subject: "開始前" },
    { ...at("2024-02-01T00:00:00"), subject: "開始時刻" },
    { ...at("2024-02-29T23:59:59"), subject: "最終秒" },
    { ...at("2024-03-01T00:00:00"), subject: "翌日" },
    { ...at("unknown"), subject: "日時なし" },
  ].map((entry, index) => ({ ...entry, id: String(index).repeat(40) }));
  const invoke = vi.fn(async (method: string, ..._args: unknown[]) => {
    if (method === "gitRevisionRefs" || method === "gitCommitHistoryRefs")
      return [];
    if (method === "gitCommitHistory") return { ...history, commits };
    if (method === "gitCommitHistorySearch")
      return { commits: commits.slice(1, 3), shallow: false, next: null };
    if (method === "gitCommitHistoryCancel") return;
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(compareCommits());
  const view = within(await openHistory(user));
  const from = await view.findByLabelText("開始日");
  const through = view.getByLabelText("終了日");
  const submit = view.getByRole<HTMLButtonElement>("button", {
    name: "履歴全体を検索",
  });
  const shown = () =>
    view
      .getAllByRole("listitem")
      .map((row) => row.querySelector("span")?.textContent);
  expect(shown()).toContain("日時なし");
  await user.type(through, "2024-02-29");
  expect(shown()).toEqual(["開始前", "開始時刻", "最終秒"]);
  await user.type(from, "2024-03-01");
  expect(view.getByRole("alert").textContent).toContain("開始日以降");
  expect(submit.getAttribute("aria-disabled")).toBe("true");
  await user.click(submit);
  expect(
    invoke.mock.calls.some(([name]) => name === "gitCommitHistorySearch"),
  ).toBe(false);
  await user.clear(from);
  await user.type(from, "2024-02-01");
  expect(shown()).toEqual(["開始時刻", "最終秒"]);
  await user.click(submit);
  expect(invoke).toHaveBeenCalledWith(
    "gitCommitHistorySearch",
    "review",
    expect.objectContaining({
      dates: {
        from: "2024-02-01",
        through: "2024-02-29",
        timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    }),
    null,
    expect.any(String),
  );
  await user.clear(through);
  expect(view.getByText(/著者日時 2024-02-01 – 2024-02-29/)).toBeDefined();
  await user.click(view.getByRole("button", { name: "直近の履歴に戻る" }));
  expect(shown()).toEqual(["開始時刻", "最終秒", "翌日"]);
});
