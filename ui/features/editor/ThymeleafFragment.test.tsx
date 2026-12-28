// @vitest-environment jsdom
import { createHash } from "node:crypto";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ThymeleafFragmentResult } from "../../../src/modules/thymeleaf/fragmentNavigation.ts";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { getDraft, putDraft } from "./drafts.ts";
import {
  FileEditor,
  type FileEditorProps,
  type OpenEditorLocation,
} from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";
import * as versions from "./textVersion.ts";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));

const session = "注文";
const directory = "src/main/resources/templates";
const path = `${directory}/order.html`;
const source =
  '\uFEFF<!DOCTYPE html>\r\n<div th:replace="~{fragments :: nav}">注文</div>\r\n';
const version = createHash("sha256").update(source).digest("hex");
const title = "Thymeleaf フラグメントを探す";
const candidate = {
  kind: "found",
  name: "nav",
  location: {
    session,
    path: `${directory}/fragments.html`,
    line: 3,
    column: 4,
    version: "target-version",
    sourceFile: { path, version },
  },
} satisfies ThymeleafFragmentResult;
const search =
  vi.fn<(...args: unknown[]) => Promise<ThymeleafFragmentResult>>();
const cancel = vi.fn();
const pane = () => editor.getEditors()[0];
const toolbar = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: title });
const panel = () => screen.getByRole("region", { name: title });
const resultButton = () =>
  within(panel()).findByRole("button", {
    name: `宣言を開く nav ${candidate.location.path}:3:4`,
  });

beforeEach(() => {
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(putDraft).mockResolvedValue(false);
  vi.stubGlobal("grove", {
    invoke: async (method: string, ...args: unknown[]) => {
      if (method === "thymeleafFragment") return search(...args);
      if (method === "cancelThymeleafFragment") cancel(...args);
    },
    on: () => () => {},
  });
  stubMonacoEnvironment();
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function file(overrides: Partial<FileEditorProps> = {}) {
  const props: FileEditorProps = {
    session,
    path,
    after: source,
    onSave: async () => {},
    openLocation: async () => false,
    structureTreeOpen: false,
    setStructureTreeOpen: () => {},
    ...overrides,
  };
  return (
    <SnippetLibrary>
      <FileEditor
        key={JSON.stringify([props.session, props.path])}
        {...props}
      />
    </SnippetLibrary>
  );
}

it("参照元の版とカーソルを送って候補を開き、版が変わった場合に元の本文を保つ", async () => {
  search.mockResolvedValue(candidate);
  const openLocation = vi
    .fn<OpenEditorLocation>()
    .mockImplementationOnce(async (_location, _excerpt, _signal, report) => {
      report?.("移動先の版が変わりました。もう一度検索してください。");
      return false;
    })
    .mockResolvedValueOnce(true);
  render(file({ openLocation }));
  await screen.findByText("保存済み");
  act(() => pane().setPosition({ lineNumber: 2, column: 25 }));
  fireEvent.click(toolbar());
  expect(within(panel()).getByRole("status").textContent).toMatch(
    /探しています/,
  );
  const focused = await resultButton();
  expect(document.activeElement).toBe(focused);
  fireEvent.click(focused);
  expect(search).toHaveBeenCalledExactlyOnceWith(
    session,
    path,
    version,
    2,
    25,
    expect.any(String),
  );
  expect(openLocation).toHaveBeenCalledExactlyOnceWith(
    candidate.location,
    undefined,
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect((await within(panel()).findByRole("alert")).textContent).toMatch(
    /移動先の版が変わりました/,
  );
  expect(pane().getValue()).toBe(source.slice(1));

  fireEvent.keyDown(focused, { key: "Escape", isComposing: true });
  expect(focused).toBe(document.activeElement);
  fireEvent.keyDown(focused, { key: "Escape" });
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  expect(pane().hasTextFocus()).toBe(true);
  fireEvent.click(toolbar());
  fireEvent.click(await resultButton());
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: title })).toBeNull(),
  );
});

it("編集中は検索を開始せず、編集より前に要求した結果も表示しない", async () => {
  const pending = deferred<ThymeleafFragmentResult>();
  search.mockReturnValueOnce(pending.promise);
  render(file());
  await screen.findByText("保存済み");
  fireEvent.click(toolbar());
  await waitFor(() => expect(search).toHaveBeenCalledOnce());
  act(() => pane().trigger("keyboard", "type", { text: "<!--手元の編集-->" }));
  expect(toolbar().disabled).toBe(true);
  expect(cancel).toHaveBeenCalledExactlyOnceWith(
    session,
    search.mock.calls[0][5],
  );
  fireEvent.click(toolbar());
  await act(() => pending.resolve(candidate));
  expect(search).toHaveBeenCalledOnce();
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  expect(pane().getValue()).toContain("<!--手元の編集-->");
});

it("版の計算中にセッションを切り替えると元の検索を開始しない", async () => {
  const delayed = deferred<string>();
  const hash = vi
    .spyOn(versions, "textVersion")
    .mockReturnValueOnce(delayed.promise);
  const view = render(file());
  await screen.findByText("保存済み");
  fireEvent.click(toolbar());
  expect(hash).toHaveBeenCalledExactlyOnceWith(source);
  view.rerender(file({ session: "別セッション" }));
  await screen.findByText("保存済み");
  await act(() => delayed.resolve(version));
  expect(search).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: title })).toBeNull();
});

it("参照元を再読込する案内、検索と移動の失敗をそれぞれ表示する", async () => {
  search
    .mockResolvedValueOnce({ kind: "stale" })
    .mockRejectedValueOnce(Error("接続が失敗しました"))
    .mockResolvedValueOnce({ kind: "unsupportedMarkup" })
    .mockResolvedValueOnce(candidate);
  const openLocation = vi
    .fn<OpenEditorLocation>()
    .mockRejectedValueOnce(Error("読み取りが失敗しました"));
  render(file({ openLocation }));
  await screen.findByText("保存済み");
  fireEvent.click(toolbar());
  await within(panel()).findByText(
    /変更を再読み込みしてから探し直してください/,
  );
  fireEvent.click(within(panel()).getByRole("button", { name: "閉じる" }));
  fireEvent.click(toolbar());
  await within(panel()).findByText("テンプレートを読み込めませんでした。");
  fireEvent.click(toolbar());
  fireEvent.click(toolbar());
  await within(panel()).findByText(
    "このテンプレートでは参照や宣言の位置を確認できませんでした。",
  );
  fireEvent.click(toolbar());
  fireEvent.click(toolbar());
  fireEvent.click(await resultButton());
  expect((await within(panel()).findByRole("alert")).textContent).toBe(
    "移動先を確認できませんでした。",
  );
});

it("テンプレートの配置でのみ操作を表示する", async () => {
  render(file({ path: "src/main/resources/static/order.html" }));
  await screen.findByText("保存済み");
  expect(screen.queryByRole("button", { name: title })).toBeNull();
});

it("移動待ちのパネルを閉じて開き直した場合に古い完了で新しい結果が消えない", async () => {
  const oldNavigation = deferred<boolean>();
  search.mockResolvedValue(candidate);
  const openLocation = vi
    .fn<OpenEditorLocation>()
    .mockReturnValueOnce(oldNavigation.promise);
  render(file({ openLocation }));
  await screen.findByText("保存済み");
  fireEvent.click(toolbar());
  fireEvent.click(await resultButton());
  fireEvent.keyDown(panel(), { key: "Escape" });
  expect(openLocation.mock.calls[0][2].aborted).toBe(true);
  fireEvent.click(toolbar());
  await resultButton();
  await act(() => oldNavigation.resolve(true));
  await resultButton();
});

it.each(["検索中", "期限超過の表示後"])(
  "%s にカーソルを別の参照へ移しても、再試行は元の参照を探す",
  async (when) => {
    const twoReferences = `${source}<aside th:insert="~{footer :: footerNav}">フッター</aside>\r\n`;
    const sourceVersion = createHash("sha256")
      .update(twoReferences)
      .digest("hex");
    const pendingSearch = deferred<ThymeleafFragmentResult>();
    search.mockReturnValueOnce(pendingSearch.promise).mockResolvedValueOnce({
      ...candidate,
      location: {
        ...candidate.location,
        sourceFile: { path, version: sourceVersion },
      },
    });
    render(file({ after: twoReferences }));
    await screen.findByText("保存済み");
    const first = { lineNumber: 2, column: 25 };
    const second = { lineNumber: 3, column: 25 };
    const moveToSecondReference = () => act(() => pane().setPosition(second));
    act(() => pane().setPosition(first));
    fireEvent.click(toolbar());
    await waitFor(() => expect(search).toHaveBeenCalledOnce());
    if (when === "検索中") moveToSecondReference();
    await act(() => pendingSearch.resolve({ kind: "timeout" }));
    const alert = await within(panel()).findByRole("alert");
    expect(alert.textContent).toBe(
      "フラグメントの検索が制限時間を超えました。",
    );
    const retry = within(panel()).getByRole("button", { name: "再試行" });
    expect(document.activeElement).toBe(retry);
    if (when === "期限超過の表示後") moveToSecondReference();
    expect(pane().getPosition()).toMatchObject(second);
    expect(pane().getValue()).toBe(twoReferences.slice(1));
    fireEvent.click(retry);
    const found = await resultButton();
    expect(document.activeElement).toBe(found);
    expect(search).toHaveBeenCalledTimes(2);
    expect(search.mock.calls.map((call) => call.slice(0, 5))).toEqual([
      [session, path, sourceVersion, 2, 25],
      [session, path, sourceVersion, 2, 25],
    ]);
    expect(search.mock.calls[0][5]).not.toEqual(search.mock.calls[1][5]);
  },
);
