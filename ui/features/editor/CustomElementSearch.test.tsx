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
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type {
  AngularJsControllerSearch,
  CustomElementSearch,
} from "../../../src/modules/editor/htmlRegistrationContract.ts";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { getDraft, putDraft } from "./drafts.ts";
import {
  FileEditor,
  type FileEditorProps,
  type OpenEditorLocation,
} from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));

const title = "カスタム要素の登録を探す";
const path = "cards.html";
const source = "<x-card>領収書</x-card>";
const version = createHash("sha256").update(source).digest("hex");
const location = {
  session: "session-a",
  path: "cards.ts",
  line: 3,
  column: 5,
  version,
  sourceFile: { path, version },
};
const matches = {
  kind: "matches",
  tag: "x-card",
  locations: [location],
  incomplete: false,
} satisfies CustomElementSearch;
const search = vi.fn<(...args: unknown[]) => Promise<CustomElementSearch>>();
const cancel = vi.fn();
const searchControllers =
  vi.fn<(...args: unknown[]) => Promise<AngularJsControllerSearch>>();
const cancelControllers = vi.fn();

beforeEach(() => {
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(putDraft).mockResolvedValue(false);
  vi.stubGlobal("grove", {
    async invoke(method: string, ...args: unknown[]) {
      if (method === "findCustomElementRegistrations") return search(...args);
      if (method === "cancelCustomElementSearch") cancel(...args);
      if (method === "findAngularJsControllers")
        return searchControllers(...args);
      if (method === "cancelAngularJsControllerSearch")
        cancelControllers(...args);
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

function renderEditor(overrides: Partial<FileEditorProps> = {}) {
  let props: FileEditorProps = {
    session: "session-a",
    path,
    after: source,
    onSave: async () => {},
    openLocation: async () => false,
    structureTreeOpen: false,
    setStructureTreeOpen: () => {},
    ...overrides,
  };
  const file = () => (
    <SnippetLibrary>
      <FileEditor key={props.session} {...props} />
    </SnippetLibrary>
  );
  const rendered = render(file());
  return (next: Partial<FileEditorProps>) => {
    props = { ...props, ...next };
    rendered.rerender(file());
  };
}

const toolbar = () => screen.getByRole("button", { name: title });
const panel = () => screen.getByRole("region", { name: title });
const candidate = () =>
  within(panel()).getByRole("button", { name: "cards.ts:3:5" });

test("検索中に別のタグへ移動すると、古い応答を表示せずに再検索できる", async () => {
  const pending = deferred<CustomElementSearch>();
  search.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({
    kind: "matches",
    tag: "x-new",
    locations: [],
    incomplete: true,
  });
  renderEditor({ after: `${source}<x-new></x-new>` });
  await screen.findByText("保存済み");
  const pane = editor.getEditors()[0];
  act(() => pane.setPosition({ lineNumber: 1, column: 3 }));
  fireEvent.click(toolbar());
  await waitFor(() => expect(search).toHaveBeenCalledTimes(1));
  const requestId = search.mock.calls[0][1];
  act(() => pane.setPosition({ lineNumber: 1, column: source.length + 3 }));
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  expect(cancel).toHaveBeenCalledExactlyOnceWith("session-a", requestId);
  await act(() => pending.resolve(matches));
  expect(screen.queryByRole("region", { name: title })).toBeNull();

  fireEvent.click(toolbar());
  expect(await within(panel()).findByText("x-new")).toBeDefined();
  expect(
    within(panel()).getByText("検索したファイルに該当する登録はありません。"),
  ).toBeDefined();
  expect(within(panel()).getByText(/検索できなかったファイル/)).toBeDefined();
});

test("別のセッションを開くと待機中の登録先への移動を中断する", async () => {
  const opening = deferred<boolean>();
  const openLocation = vi
    .fn<OpenEditorLocation>()
    .mockReturnValue(opening.promise);
  search.mockResolvedValue(matches);
  const update = renderEditor({ openLocation });
  await screen.findByText("保存済み");
  fireEvent.click(toolbar());
  await within(panel()).findByRole("button", { name: "cards.ts:3:5" });
  fireEvent.click(candidate());
  expect(openLocation).toHaveBeenCalledTimes(1);
  const [target, excerpt, signal] = openLocation.mock.calls[0];
  expect(target).toEqual(location);
  expect(excerpt).toBeUndefined();
  expect(signal.aborted).toBe(false);
  update({ session: "session-b", after: "<x-other></x-other>" });
  expect(signal.aborted).toBe(true);
  await act(() => opening.resolve(false));
  expect(screen.queryByRole("region", { name: title })).toBeNull();
});

test("HTML の検索上限を超えたときも Esc でエディターへ戻れる", async () => {
  renderEditor();
  await screen.findByText("保存済み");
  const pane = editor.getEditors()[0];
  vi.spyOn(pane.getModel()!, "getValueLength").mockReturnValueOnce(
    512 * 1024 + 1,
  );
  const focus = vi.spyOn(pane, "focus");
  fireEvent.click(toolbar());
  expect(document.activeElement).toEqual(panel());
  expect(search).not.toHaveBeenCalled();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  expect(focus).toHaveBeenCalledOnce();
});

test("版を計算している間に検索を閉じると、遅れて読み込みを始めない", async () => {
  renderEditor();
  await screen.findByText("保存済み");
  const digest = deferred<ArrayBuffer>();
  vi.spyOn(crypto.subtle, "digest").mockReturnValueOnce(digest.promise);
  fireEvent.click(toolbar());
  expect(panel().getAttribute("aria-busy")).toBe("true");
  fireEvent.click(toolbar());
  await act(() => digest.resolve(new ArrayBuffer(32)));
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  expect(search).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
});

test("XHTML では HTML のカスタム要素の検索を提示しない", async () => {
  renderEditor({ path: "cards.xhtml" });
  await screen.findByText("保存済み");
  expect(screen.queryByRole("button", { name: title })).toBeNull();
});

test("案内、検索エラー、移動エラーから操作をやり直せる", async () => {
  search
    .mockResolvedValueOnce({ kind: "noTag" })
    .mockResolvedValueOnce({ kind: "sourceTooLarge" })
    .mockRejectedValueOnce(Error("検索停止"))
    .mockResolvedValue(matches);
  const openLocation = vi
    .fn<OpenEditorLocation>()
    .mockRejectedValueOnce(Error("移動停止"))
    .mockResolvedValueOnce(true);
  renderEditor({ openLocation });
  await screen.findByText("保存済み");
  fireEvent.click(toolbar());
  await within(panel()).findByText(
    "カスタム要素のタグ名にカーソルを置いてください。",
  );
  fireEvent.click(within(panel()).getByRole("button", { name: "再検索" }));
  expect((await within(panel()).findByRole("alert")).textContent).toBe(
    "HTML の本文が検索上限を超えています。",
  );
  fireEvent.click(within(panel()).getByRole("button", { name: "再検索" }));
  expect((await within(panel()).findByRole("alert")).textContent).toBe(
    "登録を検索できませんでした。",
  );
  fireEvent.click(within(panel()).getByRole("button", { name: "再検索" }));
  fireEvent.click(
    await within(panel()).findByRole("button", { name: "cards.ts:3:5" }),
  );
  expect((await within(panel()).findByRole("alert")).textContent).toBe(
    "移動先を確認できませんでした。",
  );
  fireEvent.keyDown(panel(), { key: "Escape", isComposing: true });
  expect(panel()).toBeDefined();
  fireEvent.keyDown(panel(), { key: "Escape" });
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  fireEvent.click(toolbar());
  fireEvent.click(
    await within(panel()).findByRole("button", { name: "cards.ts:3:5" }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: title })).toBeNull(),
  );
});

const controllerTitle = "AngularJS のコントローラーを探す";

test("HTML のコントローラー名で検索し、選んだ登録場所を開く", async () => {
  const after = '<main ng-controller="ReceiptController as receipt"></main>';
  searchControllers.mockResolvedValue({
    kind: "matches",
    controller: "ReceiptController",
    locations: [location],
    incomplete: false,
  });
  const openLocation = vi.fn<OpenEditorLocation>().mockResolvedValue(true);
  renderEditor({ after, openLocation });
  await screen.findByText("保存済み");
  const offset = after.indexOf("ReceiptController") + 1;
  act(() =>
    editor.getEditors()[0].setPosition({ lineNumber: 1, column: offset + 1 }),
  );
  fireEvent.click(screen.getByRole("button", { name: controllerTitle }));
  const results = screen.getByRole("region", { name: controllerTitle });
  fireEvent.click(
    await within(results).findByRole("button", { name: "cards.ts:3:5" }),
  );
  expect(searchControllers).toHaveBeenCalledWith(
    "session-a",
    expect.any(String),
    {
      path,
      version: createHash("sha256").update(after).digest("hex"),
      source: after,
      cursor: offset,
    },
  );
  expect(openLocation).toHaveBeenCalledWith(
    location,
    undefined,
    expect.any(AbortSignal),
    expect.any(Function),
  );
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: controllerTitle })).toBeNull(),
  );
});

test("AngularJS の結果待ちで変換を始めたり別の検索を選んだりすると応答を破棄する", async () => {
  const waiting = deferred<AngularJsControllerSearch>();
  searchControllers
    .mockReturnValueOnce(waiting.promise)
    .mockResolvedValueOnce({ kind: "missing" });
  search.mockResolvedValue(matches);
  renderEditor();
  await screen.findByText("保存済み");
  const tool = screen.getByRole("button", { name: controllerTitle });
  fireEvent.click(tool);
  await waitFor(() => expect(searchControllers).toHaveBeenCalledTimes(1));
  const pane = editor.getEditors()[0];
  act(() => pane.trigger("keyboard", "compositionStart", undefined));
  expect(cancelControllers).toHaveBeenCalledExactlyOnceWith(
    "session-a",
    searchControllers.mock.calls[0][1],
  );
  expect(screen.queryByRole("region", { name: controllerTitle })).toBeNull();
  act(() => pane.trigger("keyboard", "compositionEnd", undefined));
  fireEvent.click(tool);
  const angularResults = screen.getByRole("region", { name: controllerTitle });
  expect(
    await within(angularResults).findByText(
      "ng-controller のコントローラー名にカーソルを置いてください。",
    ),
  ).toBeDefined();
  fireEvent.click(toolbar());
  await within(panel()).findByText("x-card");
  await act(() =>
    waiting.resolve({
      kind: "matches",
      controller: "Late",
      locations: [location],
      incomplete: false,
    }),
  );
  expect(screen.queryByRole("region", { name: controllerTitle })).toBeNull();
  expect(within(panel()).queryByText("Late")).toBeNull();
});
