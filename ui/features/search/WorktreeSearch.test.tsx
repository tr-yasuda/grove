// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReplacementResult } from "../../../src/modules/workspace/projectReplace.ts";
import type {
  TextMatch,
  TextSearch,
} from "../../../src/modules/workspace/searchText.ts";
import { deferred } from "../../../test/deferred.ts";
import { getDraft } from "../editor/drafts.ts";
import { WorktreeSearch } from "./WorktreeSearch.tsx";

vi.mock("../editor/drafts.ts", () => ({ getDraft: vi.fn() }));

const session = "billing";
const worktree = "/worktrees/billing";
const searchCursor = { listing: "8".repeat(64), offset: 18 };
const invoke = vi.fn<Window["grove"]["invoke"]>();
const match = (path: string, line: number): TextMatch => ({
  session,
  path,
  line,
  column: 9,
  version: "a".repeat(64),
  identity: "b".repeat(64),
  before: "price = ",
  match: "OLD_RATE",
  after: ";",
});
const ledger = match("ledger.txt", 4);
const accounts = [match("account.txt", 2), match("account.txt", 7)];

function showSearch(
  overrides: Partial<ComponentProps<typeof WorktreeSearch>> = {},
) {
  const open = vi.fn<ComponentProps<typeof WorktreeSearch>["open"]>();
  const clearError = vi.fn();
  const props = {
    comments: false,
    session,
    worktree,
    scope: "請求単価を更新 · billing",
    error: "",
    clearError,
    open,
    ...overrides,
  };
  const view = render(<WorktreeSearch {...props} />);
  return {
    ...view,
    clearError,
    open,
    searchField: screen.getByRole("combobox", {
      name: props.comments ? "コメント・パスで絞り込む" : "本文を検索",
    }),
  };
}

function button(name: string) {
  return screen.getByRole<HTMLButtonElement>("button", { name });
}
function click(name: string) {
  fireEvent.click(button(name));
}
function fill(field: HTMLElement, value: string) {
  fireEvent.change(field, { target: { value } });
}
function checkbox(name: string) {
  return screen.getByRole<HTMLInputElement>("checkbox", { name });
}

beforeEach(() => {
  invoke.mockReset();
  vi.mocked(getDraft).mockReset().mockResolvedValue(undefined);
  window.grove = { on: () => () => {}, invoke };
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

it("IMEの確定では検索せず、矢印とEnterで選んだファイルの一致行を開く", async () => {
  const opening = deferred<boolean>();
  const { searchField, open } = showSearch();
  open.mockReturnValueOnce(opening.promise);
  invoke.mockResolvedValueOnce({ matches: [accounts[0], ledger], omitted: 0 });
  expect(button("検索").disabled).toBe(true);
  fireEvent.compositionStart(searchField);
  fill(searchField, "OLD_RATE");
  fireEvent.keyDown(searchField, { key: "Enter" });
  fireEvent.click(button("検索"));
  fireEvent.compositionEnd(searchField);
  fireEvent.keyDown(searchField, { key: "Enter", keyCode: 229 });
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.keyDown(searchField, { key: "Enter" });
  expect(document.activeElement).toBe(searchField);
  expect(await screen.findByText("2 行が一致")).toBeTruthy();
  fireEvent.keyDown(searchField, { key: "ArrowUp" });
  expect(screen.getByRole("option", { selected: true }).textContent).toContain(
    "ledger.txt",
  );
  fireEvent.keyDown(searchField, { key: "ArrowDown" });
  fireEvent.keyDown(searchField, { key: "ArrowLeft" });
  expect(screen.getByRole("option", { selected: true }).textContent).toContain(
    "account.txt",
  );
  fireEvent.keyDown(searchField, { key: "ArrowUp" });
  fireEvent.keyDown(searchField, { key: "Enter" });
  expect(screen.getByText("一致した行を開いています…")).toBeTruthy();
  expect(button("検索").disabled).toBe(true);
  fireEvent.keyDown(searchField, { key: "Enter" });
  expect(open).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith(
    {
      session,
      path: "ledger.txt",
      line: 4,
      column: 9,
      version: ledger.version,
    },
    { before: "price = ", match: "OLD_RATE", after: ";" },
  );
  await act(async () => opening.resolve(false));
  expect(button("検索").disabled).toBe(false);
});

it("入力を変えてから遅れて届いた検索結果を開けず、次の検索失敗から再試行できる", async () => {
  const response = deferred<TextSearch>();
  const { searchField, open, clearError } = showSearch({
    error: "ファイルが変更されたため開けませんでした。",
  });
  invoke.mockReturnValueOnce(response.promise);
  fill(searchField, "OLD_RATE");
  click("検索");
  expect(clearError).toHaveBeenCalledTimes(1);
  expect(screen.getByText("検索中…")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain(
    "ファイルが変更された",
  );
  fill(searchField, "CURRENT_RATE");
  fireEvent.keyDown(searchField, { key: "Enter" });
  expect(invoke).toHaveBeenCalledTimes(1);
  await act(async () => response.resolve({ matches: [ledger], omitted: 0 }));
  expect(screen.queryByRole("option")).toBeNull();
  expect(open).not.toHaveBeenCalled();

  invoke.mockRejectedValueOnce(Error("検索失敗"));
  fireEvent.keyDown(searchField, { key: "Enter" });
  expect(await screen.findByText(/本文を検索できませんでした/)).toBeTruthy();
  expect(invoke).toHaveBeenLastCalledWith(
    "searchText",
    session,
    "CURRENT_RATE",
    undefined,
    expect.any(String),
  );
  expect(screen.queryByRole("option")).toBeNull();

  invoke.mockResolvedValueOnce({ matches: [], omitted: 0 });
  click("検索");
  expect(await screen.findByText("表示できる一致はありません")).toBeTruthy();
  expect(screen.queryByText(/本文を検索できませんでした/)).toBeNull();
});

it("一致行の上限と省略を知らせ、続きを検索できなくなったら最初から検索する", async () => {
  invoke
    .mockResolvedValueOnce({
      matches: [ledger],
      omitted: 1,
      limit: "matches",
      next: searchCursor,
    })
    .mockResolvedValueOnce({ matches: [], omitted: 0, changed: true })
    .mockResolvedValueOnce({
      matches: [ledger],
      omitted: 2,
      limit: "scan",
      next: searchCursor,
    });
  const { searchField } = showSearch();
  fill(searchField, "OLD_RATE");
  click("検索");
  await screen.findByText("続きにも一致行があります。");
  expect(
    screen.getByText("1 件のファイルは検索できませんでした。"),
  ).toBeTruthy();
  click("続きを検索");
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /変わりました。検索し直してください。/,
  );
  expect(screen.queryByRole("option")).toBeNull();
  expect(screen.queryByRole("button", { name: "続きを検索" })).toBeNull();
  expect(invoke).toHaveBeenLastCalledWith(
    "searchText",
    session,
    "OLD_RATE",
    searchCursor,
    expect.any(String),
  );
  click("検索");
  expect(
    await screen.findByText("まだ検索していないファイルがあります。"),
  ).toBeTruthy();
  expect(
    screen.getByText("2 件のファイルは検索できませんでした。"),
  ).toBeTruthy();
  expect(invoke).toHaveBeenLastCalledWith(
    "searchText",
    session,
    "OLD_RATE",
    undefined,
    expect.any(String),
  );
});

it.each(["成功", "失敗"])(
  "閉じた作業ツリーの検索が後から%sしても、開き直した検索結果を維持する",
  async (outcome) => {
    const finish = deferred<void>();
    const previous = finish.promise.then(() => {
      if (outcome === "失敗") throw Error("以前の作業ツリーの取得に失敗");
      return { matches: [ledger], omitted: 0 };
    });
    const nextMatch = { ...accounts[0], session: "receipts" };
    invoke
      .mockReturnValueOnce(previous)
      .mockRejectedValueOnce(Error("検索は終了済み"))
      .mockResolvedValueOnce({ matches: [nextMatch], omitted: 0 });
    const first = showSearch();
    fill(first.searchField, "OLD_RATE");
    fireEvent.keyDown(first.searchField, { key: "Enter" });
    const request = invoke.mock.calls[0]?.at(-1);
    expect(request).toEqual(expect.any(String));
    first.unmount();
    expect(invoke).toHaveBeenLastCalledWith(
      "cancelTextSearch",
      session,
      request,
    );

    const next = showSearch({
      session: "receipts",
      worktree: "/worktrees/receipts",
    });
    next.open.mockResolvedValueOnce(true);
    fill(next.searchField, "OLD_RATE");
    fireEvent.keyDown(next.searchField, { key: "Enter" });
    await screen.findByRole("option", { name: /account.txt/ });
    await act(async () => finish.resolve());

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("option", { name: /ledger.txt/ })).toBeNull();
    fireEvent.keyDown(next.searchField, { key: "Enter" });
    expect(next.open).toHaveBeenCalledExactlyOnceWith(
      {
        session: "receipts",
        path: nextMatch.path,
        line: nextMatch.line,
        column: nextMatch.column,
        version: nextMatch.version,
      },
      {
        before: nextMatch.before,
        match: nextMatch.match,
        after: nextMatch.after,
      },
    );
  },
);

it("TODO・FIXMEを開くと保存済みのコメントを検索し、変更ファイルと種類・本文で絞り込める", async () => {
  const comment: TextMatch = {
    ...ledger,
    path: "src/ledger.ts",
    column: 4,
    before: "// ",
    match: "FIXME",
    after: " carried balance",
  };
  invoke.mockResolvedValueOnce({
    matches: [
      comment,
      {
        ...comment,
        path: "src/account.ts",
        match: "TODO",
        after: " check rate",
      },
    ],
    omitted: 0,
  });
  const { searchField, open } = showSearch({ comments: true });
  expect(invoke).toHaveBeenLastCalledWith(
    "searchTodos",
    session,
    { scope: "worktree", marker: "all", filter: "" },
    undefined,
    expect.any(String),
  );
  await screen.findByText("2 件のコメント");
  fill(screen.getByRole("combobox", { name: "ファイル" }), "changed");
  fill(screen.getByRole("combobox", { name: "種類" }), "FIXME");
  fill(searchField, "carried balance");
  expect(screen.queryByRole("listbox")).toBeNull();
  invoke.mockResolvedValueOnce({ matches: [comment], omitted: 0 });
  click("検索");
  expect(invoke).toHaveBeenLastCalledWith(
    "searchTodos",
    session,
    { scope: "changed", marker: "FIXME", filter: "carried balance" },
    undefined,
    expect.any(String),
  );
  const result = await screen.findByRole("option", {
    name: /src\/ledger\.ts.*FIXME.*carried balance/,
  });
  expect(screen.getByText("1 件のコメント")).toBeTruthy();
  fireEvent.mouseDown(result);
  fireEvent.click(result);
  expect(open).toHaveBeenCalledWith(
    {
      session,
      path: "src/ledger.ts",
      line: 4,
      column: 4,
      version: comment.version,
    },
    { before: "// ", match: "FIXME", after: " carried balance" },
  );
  await waitFor(() => expect(button("検索").disabled).toBe(false));
  fill(screen.getByRole("combobox", { name: "ファイル" }), "worktree");
  fill(screen.getByRole("combobox", { name: "種類" }), "all");
  expect(screen.queryByRole("listbox")).toBeNull();
});

const reviewed = {
  key: "confirmed-preview",
  files: [
    {
      path: "ledger.txt",
      changes: [
        {
          line: 4,
          count: 1,
          before: "price = OLD_RATE;",
          after: "price = $NEW_RATE;",
          excerpt: false,
        },
      ],
    },
  ],
};
const lastReplacement: ReplacementResult = {
  key: "bulk-replacement",
  stopped: "archive.txt",
  files: [
    {
      path: "ledger.txt",
      state: "applied",
      restoreKey: "ledger-restore",
      backupKey: "ledger-backup",
      durabilityUnconfirmed: true,
    },
    { path: "archive.txt", state: "unchanged" },
    {
      path: "externally-edited.txt",
      state: "changed",
      backupKey: "changed-backup",
    },
    { path: "missing.txt", state: "unavailable", backupKey: "missing-backup" },
  ],
  previous: {
    key: "previous-replacement",
    files: [{ path: "old.txt", state: "restored" }],
  },
};

function showReplacement(
  replies: Partial<Record<string, (...args: unknown[]) => unknown>> = {},
  writable = true,
) {
  const editedPath = vi.fn<(paths: string[]) => string | undefined>();
  const filesChanged = vi.fn();
  const onBusy = vi.fn();
  const defaults = {
    searchText: (): TextSearch => ({ matches: [ledger], omitted: 0 }),
    textReplacementStatus: () => undefined,
    previewTextReplacement: () => reviewed,
    cancelTextReplacementPreview: () => undefined,
  };
  const responses: Partial<Record<string, (...args: unknown[]) => unknown>> = {
    ...defaults,
    ...replies,
  };
  invoke.mockImplementation(async (method, ...args) => {
    const response = responses[method];
    if (!response) throw Error(`予期しない呼び出し ${method}`);
    return response(...args);
  });
  const view = showSearch({
    replacement: { writable, editedPath, filesChanged, onBusy },
  });
  return { ...view, editedPath, filesChanged, onBusy };
}

async function selectLedger(searchField: HTMLElement, value = "$NEW_RATE") {
  fill(searchField, "OLD_RATE");
  click("検索");
  await screen.findByRole("option");
  click("置換対象を選ぶ");
  fill(screen.getByRole("textbox", { name: "置換する文字列" }), value);
  fireEvent.click(checkbox("ledger.txt:4"));
}

function confirmPreview() {
  click("差分を確認");
  return screen.findByRole("heading", { name: "置換する差分" });
}

function requestsFor(method: string) {
  return invoke.mock.calls.filter(([name]) => name === method);
}

it("ページを進めても選んだ行だけを保持し、変更前後を確認してから置換する", async () => {
  const saved: ReplacementResult = {
    key: "completed",
    files: [
      { path: "ledger.txt", state: "applied" },
      { path: "account.txt", state: "applied" },
    ],
  };
  const apply = deferred<ReplacementResult>();
  const oldHistory = deferred<ReplacementResult>();
  const preview = {
    ...reviewed,
    files: [
      ...reviewed.files,
      {
        path: "account.txt",
        changes: [
          {
            line: 7,
            count: 2,
            before: "OLD_RATE, OLD_RATE",
            after: "$NEW_RATE, $NEW_RATE",
            excerpt: true,
          },
        ],
      },
    ],
  };
  const { searchField, filesChanged, onBusy } = showReplacement({
    searchText: (_session, _query, cursor): TextSearch =>
      cursor
        ? { matches: [ledger], omitted: 0 }
        : {
            matches: accounts,
            omitted: 0,
            next: searchCursor,
            limit: "matches",
          },
    previewTextReplacement: () => preview,
    applyTextReplacement: () => apply.promise,
    textReplacementStatus: () => oldHistory.promise,
  });
  fill(searchField, "OLD_RATE");
  click("検索");
  await screen.findByText("続きにも一致行があります。");
  click("置換対象を選ぶ");
  const replacement = screen.getByRole("textbox", { name: "置換する文字列" });
  fill(replacement, "$NEW_RATE");
  const everyAccount = checkbox("account.txt の表示中の一致行");
  fireEvent.click(everyAccount);
  expect(checkbox("account.txt:2").checked).toBe(true);
  expect(checkbox("account.txt:7").checked).toBe(true);
  fireEvent.click(everyAccount);
  expect(checkbox("account.txt:2").checked).toBe(false);
  fireEvent.click(checkbox("account.txt:7"));
  expect(everyAccount.indeterminate).toBe(true);
  expect(screen.getByText("1 行を選択")).toBeTruthy();
  click("続きを検索");
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "ledger.txt:4" }),
  );
  expect(screen.getByText("2 行を選択")).toBeTruthy();
  const heading = await confirmPreview();
  expect(document.activeElement).toBe(heading);
  expect(screen.getByText(worktree)).toBeTruthy();
  expect(screen.getByText("2 ファイルの 3 箇所を置換")).toBeTruthy();
  expect(screen.getByText("OLD_RATE, OLD_RATE")).toBeTruthy();
  expect(screen.getByText("$NEW_RATE, $NEW_RATE")).toBeTruthy();
  expect(screen.getByText(/7 行 · 長い行の抜粋/)).toBeTruthy();
  expect(requestsFor("applyTextReplacement")).toHaveLength(0);
  expect(requestsFor("previewTextReplacement")).toEqual([
    [
      "previewTextReplacement",
      session,
      {
        query: "OLD_RATE",
        replacement: "$NEW_RATE",
        rows: [accounts[1]!, ledger].map(
          ({ path, line, version, identity }) => ({
            path,
            line,
            version,
            identity,
          }),
        ),
      },
    ],
  ]);
  click("置換を適用");
  await waitFor(() => expect(button("置換を適用").disabled).toBe(true));
  expect(button("戻る").disabled).toBe(true);
  expect(button("検索").disabled).toBe(true);
  await waitFor(() =>
    expect(requestsFor("applyTextReplacement")).toEqual([
      ["applyTextReplacement", session, preview.key],
    ]),
  );
  fireEvent.click(button("置換を適用"));
  expect(requestsFor("applyTextReplacement")).toHaveLength(1);
  await act(async () => apply.resolve(saved));
  expect(screen.getAllByText("置換済み")).toHaveLength(2);
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "前回の置換結果" }),
  );
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(filesChanged).toHaveBeenCalledWith(["ledger.txt", "account.txt"]);
  expect(onBusy).toHaveBeenLastCalledWith(false);
  await act(async () => oldHistory.resolve(lastReplacement));
  expect(screen.getAllByText("置換済み")).toHaveLength(2);
  expect(screen.queryByText("未反映")).toBeNull();
});

it("差分から戻ると置換欄にフォーカスが戻り、検索をやり直すと古い選択を破棄する", async () => {
  const deletion = {
    ...reviewed,
    files: [
      {
        path: ledger.path,
        changes: [
          {
            line: ledger.line,
            count: 1,
            before: "price = OLD_RATE;",
            after: "price = ;",
          },
        ],
      },
    ],
  };
  const { searchField } = showReplacement({
    previewTextReplacement: vi
      .fn()
      .mockReturnValueOnce(deletion)
      .mockReturnValueOnce(reviewed),
  });
  await selectLedger(searchField, "");
  await confirmPreview();
  expect(screen.getByText("price = ;")).toBeTruthy();
  click("戻る");
  const replacement = screen.getByRole("textbox", { name: "置換する文字列" });
  await waitFor(() => expect(document.activeElement).toBe(replacement));
  expect(requestsFor("cancelTextReplacementPreview")).toEqual([
    ["cancelTextReplacementPreview", session, reviewed.key],
  ]);
  expect(requestsFor("previewTextReplacement")[0]?.[2]).toMatchObject({
    replacement: "",
  });
  expect(screen.getByText("1 行を選択")).toBeTruthy();
  fill(replacement, "OLD_RATE");
  expect(button("差分を確認").disabled).toBe(true);
  click("選択を解除");
  expect(checkbox("ledger.txt:4").checked).toBe(false);
  fireEvent.click(checkbox("ledger.txt:4"));
  fireEvent.keyDown(searchField, { key: "Enter" });
  await screen.findByRole("checkbox", { name: "ledger.txt:4" });
  expect(checkbox("ledger.txt:4").checked).toBe(false);
  fill(screen.getByRole("textbox", { name: "置換する文字列" }), "$NEW_RATE");
  fireEvent.click(checkbox("ledger.txt:4"));
  await confirmPreview();
  fill(searchField, "CURRENT_RATE");
  expect(screen.queryByRole("button", { name: "置換を適用" })).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(requestsFor("cancelTextReplacementPreview")).toHaveLength(2);
  expect(requestsFor("applyTextReplacement")).toHaveLength(0);
});

it("別ページを含めて101行を選ぶと拒否し、それまで選択した100行は残る", async () => {
  const firstPage = Array.from({ length: 100 }, (_, offset) =>
    match("account.txt", offset + 1),
  );
  const { searchField } = showReplacement({
    searchText: (_session, _query, cursor): TextSearch =>
      cursor
        ? { matches: [ledger], omitted: 0 }
        : { matches: firstPage, omitted: 0, next: searchCursor },
  });
  fill(searchField, "OLD_RATE");
  click("検索");
  await screen.findByRole("button", { name: "続きを検索" });
  click("置換対象を選ぶ");
  fireEvent.click(checkbox("account.txt の表示中の一致行"));
  expect(screen.getByText("100 行を選択")).toBeTruthy();
  click("続きを検索");
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "ledger.txt:4" }),
  );
  expect(screen.getByRole("alert").textContent).toContain(
    "一度に選べるのは100行です",
  );
  expect(screen.getByText("100 行を選択")).toBeTruthy();
  expect(checkbox("ledger.txt:4").checked).toBe(false);
  click("選択を解除");
  fireEvent.click(checkbox("ledger.txt の表示中の一致行"));
  expect(screen.getByText("1 行を選択")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("差分を見ている途中で続きを検索すると、その差分の適用を止めて選択行を保持する", async () => {
  const nextPage = deferred<TextSearch>();
  const { searchField } = showReplacement({
    searchText: (_session, _query, cursor) =>
      cursor
        ? nextPage.promise
        : { matches: [ledger], omitted: 0, next: searchCursor },
  });
  await selectLedger(searchField);
  await confirmPreview();
  click("続きを検索");
  expect(screen.getByText("検索中…")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "置換を適用" })).toBeNull();
  expect(button("差分を確認").disabled).toBe(true);
  expect(requestsFor("cancelTextReplacementPreview")).toEqual([
    ["cancelTextReplacementPreview", session, reviewed.key],
  ]);
  await act(async () => nextPage.resolve({ matches: accounts, omitted: 0 }));
  expect(checkbox("account.txt:7").checked).toBe(false);
  expect(screen.getByText("1 行を選択")).toBeTruthy();
  expect(button("差分を確認").disabled).toBe(false);
  expect(requestsFor("applyTextReplacement")).toHaveLength(0);
});

it("差分を取得できないときは選択と入力を残し、内容を確認して再試行できる", async () => {
  const { searchField } = showReplacement({
    previewTextReplacement: vi
      .fn()
      .mockRejectedValueOnce(Error("対象の版が変わった"))
      .mockResolvedValueOnce(reviewed),
  });
  await selectLedger(searchField);
  click("差分を確認");
  expect((await screen.findByRole("alert")).textContent).toContain(
    "差分を作れませんでした",
  );
  expect(screen.getByText("1 行を選択")).toBeTruthy();
  expect(button("差分を確認").disabled).toBe(false);
  const replacement = screen.getByRole<HTMLInputElement>("textbox", {
    name: "置換する文字列",
  });
  expect(replacement.value).toBe("$NEW_RATE");
  click("検索");
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "ledger.txt:4" }),
  );
  await confirmPreview();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(requestsFor("applyTextReplacement")).toHaveLength(0);
});

it.each([
  {
    condition: "開いているファイルに未保存の編集がある",
    message: /先にファイルを保存/,
    openEdits: [ledger.path],
    readDraft: async () => undefined,
  },
  {
    condition: "閉じたファイルに復旧用の下書きがある",
    message: /ファイルを開いて下書きを確認/,
    openEdits: [],
    readDraft: async () => ({
      key: JSON.stringify([session, ledger.path]),
      base: ledger.version,
      text: "下書き",
      time: 0,
    }),
  },
  {
    condition: "下書き保管先を読み取れない",
    message: /未保存の編集の有無を確認できませんでした/,
    openEdits: [],
    readDraft: async () => {
      throw Error("IndexedDB が停止");
    },
  },
  {
    condition: "下書きの照合中にエディターで編集を始めた",
    message: /ファイルを開いて下書きを確認/,
    openEdits: [undefined, ledger.path],
    readDraft: async () => undefined,
  },
])(
  "$condition 場合は確認した差分を保ち書き込みを止める",
  async ({ message, openEdits, readDraft }) => {
    const { searchField, editedPath, filesChanged } = showReplacement();
    await selectLedger(searchField);
    const heading = await confirmPreview();
    for (const path of openEdits) editedPath.mockReturnValueOnce(path);
    vi.mocked(getDraft).mockImplementation(readDraft);
    click("置換を適用");
    expect((await screen.findByRole("alert")).textContent).toMatch(message);
    expect(screen.getByRole("heading", { name: "置換する差分" })).toBe(heading);
    expect(button("置換を適用").disabled).toBe(false);
    expect(requestsFor("applyTextReplacement")).toHaveLength(0);
    expect(filesChanged).not.toHaveBeenCalled();
  },
);

it.each([true, false])(
  "適用の応答が途切れたら履歴を照合して警告を出し、再送しない（履歴を取得できる=%s）",
  async (historyAvailable) => {
    const history = vi.fn().mockResolvedValueOnce(undefined);
    if (historyAvailable) history.mockResolvedValueOnce(lastReplacement);
    else history.mockRejectedValueOnce(Error("履歴を確認できない"));
    const { searchField, filesChanged } = showReplacement({
      applyTextReplacement: () => {
        throw Error("応答が失われた");
      },
      textReplacementStatus: history,
    });
    await selectLedger(searchField);
    await confirmPreview();
    click("置換を適用");
    expect(
      (await screen.findByText(/書き込みの応答を確認できませんでした/))
        .textContent,
    ).toContain("置換結果と現在のファイルを確認");
    expect(requestsFor("textReplacementStatus")).toHaveLength(2);
    expect(requestsFor("applyTextReplacement")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "置換を適用" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(filesChanged).toHaveBeenCalledWith(["ledger.txt"]);
    const heading = screen.queryByRole("heading", { name: "前回の置換結果" });
    expect(heading !== null).toBe(historyAvailable);
    expect(document.activeElement === heading).toBe(historyAvailable);
  },
);

it("前回の部分反映と復元履歴を読み込み、選んだ1ファイルを確認してから復元する", async () => {
  const restarted = vi
    .fn()
    .mockRejectedValueOnce(Error("起動直後は履歴が読めない"))
    .mockResolvedValueOnce(lastReplacement);
  const restored: ReplacementResult = {
    key: lastReplacement.key,
    files: [{ path: "ledger.txt", state: "restored" }],
  };
  const { filesChanged } = showReplacement({
    textReplacementStatus: restarted,
    restoreTextReplacement: () => restored,
  });
  click("置換対象を選ぶ");
  await act(async () => {});
  click("一致行を開く");
  click("置換対象を選ぶ");
  const restoreLabel = "ledger.txt を元に戻す";
  const restore = await screen.findByRole("button", { name: restoreLabel });
  expect(screen.getByRole("alert").textContent).toContain(
    "このファイルの書き込みで停止しました。 archive.txt",
  );
  const archive = screen
    .getByText("archive.txt", { exact: true })
    .closest("li")!;
  expect(within(archive).getByText("未反映")).toBeTruthy();
  expect(screen.getByText("別の変更あり")).toBeTruthy();
  expect(screen.getByText("参照できません")).toBeTruthy();
  expect(screen.getByText(/書き込みの永続化は未確認/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "その前の置換" })).toBeTruthy();
  expect(screen.getByText("復元済み")).toBeTruthy();
  fireEvent.click(restore);
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "復元内容を確認" }),
  );
  expect(
    screen.getByText(/置換前の保存内容に戻します。 ledger.txt/),
  ).toBeTruthy();
  click("戻る");
  await waitFor(() =>
    expect(document.activeElement).toBe(button(restoreLabel)),
  );
  expect(requestsFor("restoreTextReplacement")).toHaveLength(0);
  click(restoreLabel);
  click("復元を適用");
  await screen.findByRole("heading", { name: "前回の置換結果" });
  expect(screen.getByText("復元済み")).toBeTruthy();
  expect(screen.queryByRole("button", { name: restoreLabel })).toBeNull();
  expect(requestsFor("restoreTextReplacement")).toEqual([
    ["restoreTextReplacement", session, lastReplacement.key, "ledger-restore"],
  ]);
  expect(filesChanged).toHaveBeenCalledWith(["ledger.txt"]);
});

it("書き込みできないセッションでも履歴と退避内容を読める", async () => {
  const prefix = "行".repeat(8100) + "🧾" + "行".repeat(159);
  const before = prefix + "OLD_RATE" + "x".repeat(8100);
  const current = prefix + "NEW_RATE" + "x".repeat(8100);
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const read = vi
    .fn()
    .mockRejectedValueOnce(Error("退避を読み取れない"))
    .mockResolvedValueOnce({ path: ledger.path, before, current });
  const { searchField } = showReplacement(
    {
      textReplacementStatus: () => lastReplacement,
      readTextReplacementBackup: read,
    },
    false,
  );
  fill(searchField, "OLD_RATE");
  click("検索");
  await screen.findByRole("option");
  click("置換対象を選ぶ");
  expect(checkbox("ledger.txt:4").disabled).toBe(true);
  const restore = await screen.findByRole<HTMLButtonElement>("button", {
    name: "ledger.txt を元に戻す",
  });
  expect(restore.disabled).toBe(true);
  click("ledger.txt の退避内容を確認");
  expect(
    await screen.findByText("退避内容を読み込めませんでした。"),
  ).toBeTruthy();
  click("ledger.txt の退避内容を確認");
  const backup = await screen.findByRole("heading", {
    name: "置換前の退避内容",
  });
  expect(document.activeElement).toBe(backup);
  const beforeExcerpt = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "置換前",
  }).value;
  expect(beforeExcerpt).toMatch(/^…\n🧾.*OLD_RATE.*\n…$/su);
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "現在のファイル" })
      .value,
  ).toContain("NEW_RATE");
  expect(beforeExcerpt.length).toBeLessThan(before.length);
  click("置換前の全文をコピー");
  expect(
    await screen.findByText("置換前の全文をコピーしました。"),
  ).toBeTruthy();
  expect(writeText).toHaveBeenCalledWith(before);
  click("戻る");
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "前回の置換結果" }),
    ),
  );
});

it("現行ファイルを読めない場合に退避した全文を選択し、元の改行と BOM で保存する", async () => {
  const before = "\ufeff" + "単価 = OLD_RATE;\r\n".repeat(1000);
  vi.stubGlobal("navigator", {
    clipboard: { writeText: vi.fn().mockRejectedValue(Error("権限なし")) },
  });
  const createObjectURL = vi.fn().mockReturnValue("blob:backup");
  const revokeObjectURL = vi.fn();
  class DownloadUrl extends URL {
    static createObjectURL = createObjectURL;
    static revokeObjectURL = revokeObjectURL;
  }
  vi.stubGlobal("URL", DownloadUrl);
  const download = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => {});
  showReplacement({
    textReplacementStatus: () => lastReplacement,
    readTextReplacementBackup: () => ({ path: "missing.txt", before }),
  });
  click("置換対象を選ぶ");
  fireEvent.click(
    await screen.findByRole("button", { name: "missing.txt の退避内容を確認" }),
  );
  expect(
    await screen.findByText("現在のファイルを読み込めません。"),
  ).toBeTruthy();
  const excerpt = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: /^置換前$/,
  }).value;
  expect(button("退避ファイルを保存")).toBeTruthy();
  click("置換前の全文をコピー");
  expect(await screen.findByText(/置換前の全文を選択しました/)).toBeTruthy();
  const full = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "置換前の全文",
  });
  expect(document.activeElement).toBe(full);
  expect(full.value.slice(full.selectionStart, full.selectionEnd)).toBe(
    "\ufeff" + "単価 = OLD_RATE;\n".repeat(1000),
  );
  click("比較の抜粋に戻る");
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: /^置換前$/,
    }).value,
  ).toBe(excerpt);
  expect(screen.queryByText(/置換前の全文を選択しました/)).toBeNull();
  vi.useFakeTimers();
  try {
    click("退避ファイルを保存");
    expect(download).toHaveBeenCalledTimes(1);
    expect(download.mock.instances[0]).toMatchObject({
      download: "before-missing.txt",
      href: "blob:backup",
    });
    expect(createObjectURL).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "text/plain;charset=utf-8",
        size: new TextEncoder().encode(before).length,
      }),
    );
    vi.runOnlyPendingTimers();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:backup");
  } finally {
    vi.useRealTimers();
  }
});

it("マウスを押している間は検索欄に留まり、クリック完了で選んだ一致位置を1回開く", async () => {
  const { searchField, open } = showSearch();
  open.mockResolvedValueOnce(true);
  invoke.mockResolvedValueOnce({ matches: [accounts[0], ledger], omitted: 0 });
  fill(searchField, "OLD_RATE");
  fireEvent.keyDown(searchField, { key: "Enter" });
  const match = await screen.findByRole("option", { name: /ledger.txt/ });
  expect(document.activeElement).toBe(searchField);
  const pointerState = await userEvent.pointer({
    keys: "[MouseLeft>]",
    target: match,
  });
  expect(document.activeElement).toBe(searchField);
  expect(open).not.toHaveBeenCalled();
  await userEvent.pointer(
    { keys: "[/MouseLeft]", target: match },
    { pointerState },
  );
  expect(open).toHaveBeenCalledExactlyOnceWith(
    {
      session,
      path: ledger.path,
      line: ledger.line,
      column: ledger.column,
      version: ledger.version,
    },
    { before: ledger.before, match: ledger.match, after: ledger.after },
  );
});

it("置換前の履歴読込が後から失敗しても、置換を終えた最新の結果を保持する", async () => {
  const finishRead = deferred<void>();
  const latest: ReplacementResult = {
    key: "newest",
    files: [{ path: "ledger.txt", state: "applied" }],
  };
  const status = vi
    .fn()
    .mockImplementationOnce(async () => {
      await finishRead.promise;
      throw Error("前回分の履歴が取得できない");
    })
    .mockResolvedValue(lastReplacement);
  const { searchField } = showReplacement({
    textReplacementStatus: status,
    applyTextReplacement: () => latest,
  });
  await selectLedger(searchField);
  await confirmPreview();
  click("置換を適用");
  await screen.findByText("置換済み");
  await act(async () => finishRead.resolve());
  click("一致行を開く");
  click("置換対象を選ぶ");
  expect(screen.getByText("置換済み")).toBeTruthy();
  expect(screen.queryByText("未反映")).toBeNull();
  expect(status).toHaveBeenCalledOnce();
});
