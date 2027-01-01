// @vitest-environment jsdom
import { createHash, webcrypto } from "node:crypto";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { editor, Selection } from "monaco-editor/editor/editor.api.js";
import { StickyScrollController } from "monaco-editor/editor/contrib/stickyScroll/browser/stickyScrollController.js";
import { createRef } from "react";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { deferred } from "../../../test/deferred.ts";
import {
  FileEditor,
  type EditorPoint,
  type FileEditorProps,
} from "./FileEditor.tsx";
import { getDraft, putDraft } from "./drafts.ts";
import { postfixEdit } from "./postfixTemplate.ts";
import type { PostfixRequest } from "./postfixTemplate.worker.ts";
import {
  createSearchIndex,
  type SearchRequest,
} from "../search/searchIndex.ts";
import { saveBuffer } from "./saveBuffer.ts";
import { SnippetLibrary } from "./SnippetLibrary.tsx";
import type { EditorLineBookmarkActions } from "./useEditorLineBookmarks.ts";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));
const postfixWorker = vi.hoisted(() => ({
  terminate: vi.fn(),
  fault: undefined as
    | "start"
    | "send"
    | "error"
    | "messageerror"
    | "reply"
    | "timeout"
    | undefined,
}));

vi.mock("./postfixTemplate.worker.ts?worker", () => ({
  default: class {
    onmessage?: (
      event: MessageEvent<ReturnType<typeof postfixEdit> | null>,
    ) => void;
    onerror?: (event: ErrorEvent) => void;
    onmessageerror?: () => void;
    constructor() {
      if (postfixWorker.fault === "start") throw Error("Worker が起動できない");
    }
    terminate = postfixWorker.terminate;
    postMessage({ path, text, offset, indentUnit, eol }: PostfixRequest) {
      if (postfixWorker.fault === "send") throw Error("Worker に送信できない");
      if (postfixWorker.fault === "timeout") return;
      if (postfixWorker.fault === "error") {
        queueMicrotask(() => this.onerror?.(new ErrorEvent("error")));
        return;
      }
      if (postfixWorker.fault === "messageerror") {
        queueMicrotask(() => this.onmessageerror?.());
        return;
      }
      const plan = postfixEdit(path, text, offset, indentUnit, eol);
      const data =
        postfixWorker.fault === "reply" && plan
          ? { ...plan, end: text.length + 1 }
          : plan;
      queueMicrotask(() =>
        this.onmessage?.(new MessageEvent("message", { data: data ?? null })),
      );
    }
  },
}));

vi.mock("../search/search.worker.ts?worker", () => ({
  default: class {
    private search = createSearchIndex();
    onmessage?: (reply: {
      data: ReturnType<ReturnType<typeof createSearchIndex>>;
    }) => void;
    postMessage(request: SearchRequest) {
      const data = this.search(request);
      queueMicrotask(() => this.onmessage?.({ data }));
    }
    terminate() {}
  },
}));

const initial = "first\nsecond\n";
const path = "work.txt";
const session = "first";
const draftKey = JSON.stringify([session, path]);

beforeEach(() => {
  postfixWorker.fault = undefined;
  postfixWorker.terminate.mockClear();
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(putDraft).mockResolvedValue(false);
  vi.stubGlobal("grove", {
    invoke: vi.fn().mockResolvedValue({}),
    on: () => () => {},
  });
  stubMonacoEnvironment();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  localStorage.clear();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderEditor(overrides: Partial<FileEditorProps> = {}) {
  let props: FileEditorProps = {
    session,
    path,
    after: initial,
    onSave: vi.fn().mockResolvedValue(undefined),
    openLocation: async () => false,
    structureTreeOpen: false,
    setStructureTreeOpen: () => {},
    ...overrides,
  };
  const fileEditor = () => (
    <SnippetLibrary>
      <FileEditor
        key={JSON.stringify([props.session, props.path])}
        {...props}
      />
    </SnippetLibrary>
  );
  const view = render(fileEditor());
  return {
    unmount: view.unmount,
    update(next: Partial<FileEditorProps>) {
      props = { ...props, ...next };
      view.rerender(fileEditor());
    },
  };
}

function pane() {
  const [active] = editor.getEditors();
  if (!active) throw Error("エディターを開けませんでした。");
  return active;
}

function type(text: string) {
  act(() => pane().trigger("keyboard", "type", { text }));
}

function clickSave() {
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
}

function openFileComparison() {
  fireEvent.click(screen.getByRole("button", { name: "このファイルの操作" }));
  fireEvent.click(screen.getByRole("button", { name: "別のファイルと比較" }));
  return within(screen.getByRole("dialog", { name: "別のファイルと比較" }));
}

it("比較先を読み込んでいる間に本文が変わった場合は古い本文の差分を表示しない", async () => {
  const selected = "reference.txt";
  const pending = deferred<string>();
  const invoke = vi.mocked(window.grove.invoke);
  invoke.mockImplementation(async (operation) =>
    operation === "readEditorText" ? pending.promise : {},
  );
  renderEditor({ projectFiles: [path, selected] });
  await screen.findByText("保存済み");
  const comparison = openFileComparison();
  fireEvent.click(await comparison.findByRole("option", { name: selected }));
  expect(invoke).toHaveBeenCalledWith("readEditorText", session, selected);

  type("編集中に追記");
  await act(() => pending.resolve("reference content"));
  expect(comparison.getByRole("alert").textContent).toContain(
    "エディターの本文が変わりました",
  );
  expect(
    comparison.queryByText("保存済み · reference.txt", { exact: false }),
  ).toBeNull();
  expect(pane().getModel()?.getValue()).toBe("編集中に追記" + initial);
});

it("比較先を連続して選んでも、実行中の読み込みに続けて最後の候補だけを読み込む", async () => {
  const currentRead = deferred<string>();
  const latestRead = deferred<string>();
  const readTarget = vi.fn((target: unknown) =>
    target === "slow.txt" ? currentRead.promise : latestRead.promise,
  );
  vi.mocked(window.grove.invoke).mockImplementation(
    async (operation, _session, target) =>
      operation === "readEditorText" ? readTarget(target) : {},
  );
  renderEditor({
    projectFiles: [path, "slow.txt", "skipped.txt", "chosen.txt"],
  });
  await screen.findByText("保存済み");
  const comparison = openFileComparison();
  const slow = await comparison.findByRole("option", { name: "slow.txt" });
  fireEvent.click(slow);
  fireEvent.click(slow);
  fireEvent.click(comparison.getByRole("option", { name: "skipped.txt" }));
  const chosen = comparison.getByRole("option", { name: "chosen.txt" });
  fireEvent.click(chosen);
  fireEvent.click(chosen);
  expect(readTarget.mock.calls).toEqual([["slow.txt"]]);
  expect(comparison.getByRole("status").textContent).toContain("chosen.txt");

  await act(() => currentRead.resolve("old comparison"));
  expect(readTarget.mock.calls).toEqual([["slow.txt"], ["chosen.txt"]]);
  expect(comparison.queryByText(/保存済み · slow.txt/)).toBeNull();
  await act(() => latestRead.resolve("latest comparison"));
  expect(comparison.getByText(/保存済み · chosen.txt/)).toBeDefined();
});

it("別の候補を挟んで同じ比較先を選び直したら、最後に選んだときの本文を読み込む", async () => {
  const firstRead = deferred<string>();
  const secondRead = deferred<string>();
  const readTarget = vi
    .fn()
    .mockReturnValueOnce(firstRead.promise)
    .mockReturnValueOnce(secondRead.promise);
  vi.mocked(window.grove.invoke).mockImplementation(
    async (operation, _session, target) =>
      operation === "readEditorText" ? readTarget(target) : {},
  );
  renderEditor({ projectFiles: [path, "reference.txt", "other.txt"] });
  await screen.findByText("保存済み");
  const comparison = openFileComparison();
  const reference = await comparison.findByRole("option", {
    name: "reference.txt",
  });
  fireEvent.click(reference);
  fireEvent.click(comparison.getByRole("option", { name: "other.txt" }));
  fireEvent.click(reference);
  expect(readTarget.mock.calls).toEqual([["reference.txt"]]);

  await act(() => firstRead.resolve("before external save"));
  expect(readTarget.mock.calls).toEqual([["reference.txt"], ["reference.txt"]]);
  expect(comparison.queryByText(/保存済み · reference.txt/)).toBeNull();
  await act(() => secondRead.resolve("after external save"));
  expect(comparison.getByText(/保存済み · reference.txt/)).toBeDefined();
  expect(editor.getDiffEditors()[0]?.getModel()?.original.getValue()).toBe(
    "after external save",
  );
});

it("比較を閉じると保留した読み込みを破棄し、開き直しても同時に読み込まない", async () => {
  const currentRead = deferred<void>();
  const failedRead = currentRead.promise.then(() => {
    throw Error("前の比較で読み込みに失敗した");
  });
  const readTarget = vi.fn((target: unknown) =>
    target === "slow.txt" ? failedRead : Promise.resolve("reference"),
  );
  vi.mocked(window.grove.invoke).mockImplementation(
    async (operation, _session, target) =>
      operation === "readEditorText" ? readTarget(target) : {},
  );
  renderEditor({
    projectFiles: [path, "slow.txt", "cancelled.txt", "chosen.txt"],
  });
  await screen.findByText("保存済み");
  const comparison = openFileComparison();
  fireEvent.click(await comparison.findByRole("option", { name: "slow.txt" }));
  fireEvent.click(comparison.getByRole("option", { name: "cancelled.txt" }));
  const close = comparison.getAllByRole("button", { name: "閉じる" }).at(-1)!;
  fireEvent.click(close);
  fireEvent.click(screen.getByRole("button", { name: "別のファイルと比較" }));
  const reopened = within(
    screen.getByRole("dialog", { name: "別のファイルと比較" }),
  );
  fireEvent.click(await reopened.findByRole("option", { name: "chosen.txt" }));
  expect(readTarget.mock.calls).toEqual([["slow.txt"]]);

  await act(() => currentRead.resolve());
  expect(readTarget.mock.calls).toEqual([["slow.txt"], ["chosen.txt"]]);
  expect(reopened.getByText(/保存済み · chosen.txt/)).toBeDefined();
});

it("別のセッションで同じファイルを開くと、前のセッションの比較結果を表示しない", async () => {
  const pending = deferred<string>();
  const targetPath = "reference.txt";
  const invoke = vi.mocked(window.grove.invoke);
  invoke.mockImplementation(async (operation, sessionId) =>
    operation === "readEditorText"
      ? sessionId === session
        ? pending.promise
        : "second reference"
      : {},
  );
  const view = renderEditor({ projectFiles: [path, targetPath] });
  await screen.findByText("保存済み");
  const first = openFileComparison();
  fireEvent.click(await first.findByRole("option", { name: targetPath }));
  expect(invoke).toHaveBeenCalledWith("readEditorText", session, targetPath);
  view.update({ session: "second" });
  await screen.findByText("保存済み");
  expect(screen.queryByRole("dialog")).toBeNull();

  const second = openFileComparison();
  await act(() => pending.resolve("first reference"));
  expect(second.queryByText(/保存済み · reference.txt/)).toBeNull();
  fireEvent.click(await second.findByRole("option", { name: targetPath }));
  expect(invoke).toHaveBeenCalledWith("readEditorText", "second", targetPath);
  await second.findByText(/保存済み · reference.txt/);
});

it("読み込めなかった比較先を検索欄から選び直し、空のファイルも比較できる", async () => {
  const target = "reference.txt";
  const reads = vi
    .fn()
    .mockRejectedValueOnce(Error("READ_FAILED"))
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce("");
  vi.mocked(window.grove.invoke).mockImplementation(async (operation) =>
    operation === "readEditorText" ? reads() : {},
  );
  renderEditor({ projectFiles: [path, target] });
  await screen.findByText("保存済み");
  const comparison = openFileComparison();
  const search = comparison.getByRole<HTMLInputElement>("combobox");
  fireEvent.change(search, { target: { value: "reference" } });
  const option = await comparison.findByRole("option", { name: target });

  fireEvent.click(option);
  expect((await comparison.findByRole("alert")).textContent).toContain("8 MiB");
  expect(search.value).toBe("reference");
  fireEvent.click(option);
  expect((await comparison.findByRole("alert")).textContent).toContain(
    "UTF-8 テキストを読み込めませんでした",
  );
  expect(search.value).toBe("reference");
  fireEvent.click(option);
  await comparison.findByText(/保存済み · reference.txt/);

  fireEvent.click(comparison.getByRole("button", { name: "比較先を選び直す" }));
  expect(comparison.getByRole("combobox")).toBe(document.activeElement);
  expect(comparison.queryByRole("alert")).toBeNull();
});

it("固定行を切り替えてもエディターと未保存の本文を保ち、次に開くファイルへ引き継ぐ", async () => {
  localStorage.setItem("grove.editor.stickyLines", JSON.stringify("true"));
  const view = renderEditor();
  await screen.findByText("保存済み");
  const active = pane();
  const model = active.getModel();
  type("下書き");
  const show = active.getAction("grove.editor.showStickyLines");
  const hide = active.getAction("grove.editor.hideStickyLines");
  expect(show?.isSupported()).toBe(true);
  expect(hide?.isSupported()).toBe(false);
  expect(active.getOption(editor.EditorOption.stickyScroll).enabled).toBe(
    false,
  );

  await act(async () => show?.run());
  expect(show?.isSupported()).toBe(false);
  expect(hide?.isSupported()).toBe(true);
  expect(active.getOption(editor.EditorOption.stickyScroll).enabled).toBe(true);
  expect(pane().getModel()).toBe(model);
  expect(model?.getValue()).toBe(`下書き${initial}`);

  view.update({ path: "second.txt" });
  await screen.findByText("保存済み");
  const reopened = pane();
  expect(reopened.getOption(editor.EditorOption.stickyScroll).enabled).toBe(
    true,
  );
  await act(async () =>
    reopened.getAction("grove.editor.hideStickyLines")?.run(),
  );

  view.update({ path: "third.txt" });
  await screen.findByText("保存済み");
  expect(pane().getOption(editor.EditorOption.stickyScroll).enabled).toBe(
    false,
  );
});

it("固定行への移動は現在の編集画面に固定行があるときだけ選べる", async () => {
  const view = renderEditor();
  await screen.findByText("保存済み");
  const active = pane();
  const focus = active.getAction("grove.editor.focusStickyLines");
  expect(focus?.isSupported()).toBe(false);
  if (
    !("createContextKey" in active) ||
    typeof active.createContextKey !== "function"
  )
    throw Error("スタンドアロンのエディターがありません。");
  const visible: editor.IContextKey<boolean> = active.createContextKey(
    "stickyScrollVisible",
    false,
  );
  visible.set(true);
  expect(focus?.isSupported()).toBe(true);
  await act(async () => focus?.run());
  visible.reset();

  const stickyScroll = active.getContribution<StickyScrollController>(
    StickyScrollController.ID,
  );
  if (!stickyScroll) throw Error("固定行のコントローラーがありません。");
  const stickyFocus: editor.IContextKey<boolean> = active.createContextKey(
    "stickyScrollFocused",
    false,
  );
  const navigation = [
    {
      id: "grove.editor.previousStickyLine",
      run: vi.spyOn(stickyScroll, "focusPrevious"),
    },
    {
      id: "grove.editor.nextStickyLine",
      run: vi.spyOn(stickyScroll, "focusNext"),
    },
    {
      id: "grove.editor.goToStickyLine",
      run: vi.spyOn(stickyScroll, "goToFocused").mockImplementation(() => {}),
    },
    {
      id: "grove.editor.returnFromStickyLines",
      run: vi.spyOn(active, "focus"),
    },
  ];
  for (const { id } of navigation)
    expect(active.getAction(id)?.isSupported()).toBe(false);
  stickyFocus.set(true);
  for (const { id, run } of navigation) {
    expect(active.getAction(id)?.isSupported()).toBe(true);
    await act(async () => active.getAction(id)?.run());
    expect(run).toHaveBeenCalledOnce();
  }
  stickyFocus.reset();

  const container = active.getContainerDomNode();
  const body = document.createElement("div");
  const stickyWidget = document.createElement("div");
  stickyWidget.className = "sticky-widget";
  container.append(body, stickyWidget);
  const openMenu = vi.fn();
  body.addEventListener("contextmenu", openMenu);
  stickyWidget.addEventListener("contextmenu", openMenu);
  const rightClick = () =>
    new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  body.dispatchEvent(rightClick());
  expect(stickyWidget.dispatchEvent(rightClick())).toBe(false);
  expect(openMenu).toHaveBeenCalledTimes(1);
  const mouseDown = (button: number) =>
    new MouseEvent("mousedown", { button, bubbles: true, cancelable: true });
  expect(stickyWidget.dispatchEvent(mouseDown(0))).toBe(true);
  expect(stickyWidget.dispatchEvent(mouseDown(2))).toBe(false);

  view.update({ path: "preview.txt", onSave: undefined });
  await screen.findByText("読み取り専用");
  expect(pane().getAction("grove.editor.focusStickyLines")).toBe(null);
  expect(pane().getAction("grove.editor.showStickyLines")).toBe(null);
});

it("保存中の追記を残し、次の保存でその追記を反映する", async () => {
  const committed = deferred<void>();
  const save = vi
    .fn<NonNullable<FileEditorProps["onSave"]>>()
    .mockReturnValueOnce(committed.promise)
    .mockResolvedValue(undefined);
  const view = renderEditor({ onSave: save });
  await screen.findByText("保存済み");

  act(() => pane().setPosition({ lineNumber: 2, column: 1 }));
  type("A");
  clickSave();
  expect(save).toHaveBeenCalledExactlyOnceWith(
    "first\nAsecond\n",
    { line: 2, column: 1 },
    undefined,
  );
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "保存中…" }).disabled,
  ).toBe(true);

  type("B");
  await act(() => {
    view.update({ after: "first\nAsecond\n" });
    committed.resolve();
  });
  expect(screen.getByText("未保存")).toBeDefined();
  expect(save).toHaveBeenCalledOnce();

  clickSave();
  expect(save).toHaveBeenNthCalledWith(
    2,
    "first\nABsecond\n",
    { line: 2, column: 2 },
    undefined,
  );
  await screen.findByText("保存済み");
});

it("編集の元になった本文が再読み込みで変わった場合は、保存を止めて編集を残す", async () => {
  const save = vi.fn();
  const view = renderEditor({ onSave: save });
  await screen.findByText("保存済み");
  type("A");
  const external = "someone else changed this\n";
  view.update({ after: external });

  clickSave();
  expect(
    screen.getByText(/編集中にファイルが再読み込みされました/),
  ).toBeDefined();
  expect(pane().getValue()).toBe("Afirst\nsecond\n");
  expect(save).not.toHaveBeenCalled();
  view.unmount();
  expect(vi.mocked(putDraft).mock.lastCall?.slice(0, 4)).toEqual([
    draftKey,
    initial,
    "Afirst\nsecond\n",
    undefined,
  ]);
});

it("保存結果が分からないまま元に戻した編集を、書き込み済みの本文から復元できる", async () => {
  const save = vi.fn().mockRejectedValueOnce(Error("書き込み結果が不明です"));
  vi.mocked(putDraft).mockResolvedValue(true);
  const view = renderEditor({ onSave: save });
  await screen.findByText("保存済み");
  type("A");
  clickSave();
  await screen.findByText(/書き込み結果が不明です/);
  await act(() => pane().getModel()?.undo());
  await screen.findByText("未保存・下書きあり");
  expect(save).toHaveBeenCalledOnce();
  expect(pane().getValue()).toBe(initial);
  const written = "Afirst\nsecond\n";
  expect(vi.mocked(putDraft).mock.lastCall?.slice(0, 4)).toEqual([
    draftKey,
    initial,
    initial,
    written,
  ]);
  view.unmount();

  vi.mocked(getDraft).mockResolvedValueOnce({
    key: draftKey,
    text: initial,
    base: initial,
    pendingBase: written,
    time: 1,
  });
  save.mockResolvedValueOnce(undefined);
  renderEditor({ after: written, onSave: save });
  fireEvent.click(await screen.findByRole("button", { name: "下書きを復元" }));
  expect(pane().getValue()).toBe(initial);
  expect(screen.getByText("未保存")).toBeDefined();
  clickSave();
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.lastCall?.[0]).toBe(initial);
  await screen.findByText("保存済み");
});

it("別セッションで同名ファイルを開くと、前のセッションの遅れた下書きを表示しない", async () => {
  const oldDraft = deferred<Awaited<ReturnType<typeof getDraft>>>();
  vi.mocked(getDraft).mockReturnValueOnce(oldDraft.promise);
  const view = renderEditor();
  expect(screen.getByText("下書きを確認中…")).toBeDefined();
  const newerText = "different worktree\n";
  view.update({ session: "new session", after: newerText });
  await screen.findByText("保存済み");
  type("B");

  await act(() =>
    oldDraft.resolve({
      key: draftKey,
      text: "draft in the first worktree\n",
      base: initial,
      time: 1,
    }),
  );
  expect(screen.queryByText("未保存の下書きがあります。")).toBeNull();
  expect(screen.queryByText(/ディスクの内容が変わりました/)).toBeNull();
  expect(pane().getValue()).toBe(`B${newerText}`);
  expect(screen.getByText("未保存")).toBeDefined();
  view.unmount();
  expect(vi.mocked(putDraft).mock.lastCall?.slice(0, 3)).toEqual([
    JSON.stringify(["new session", path]),
    newerText,
    `B${newerText}`,
  ]);
});

it("下書きの確認に失敗したときは書き込めず、再確認後に元の下書きを復元できる", async () => {
  const savedDraft = "\uFEFFdraft\r\nsecond\r\n";
  const savedFile = "\uFEFFfirst\nsecond\n";
  vi.mocked(getDraft)
    .mockRejectedValueOnce(Error("下書きにアクセスできません"))
    .mockResolvedValueOnce({
      key: draftKey,
      text: savedDraft,
      base: savedFile,
      time: 1,
    });
  const save = vi.fn().mockResolvedValue(undefined);
  renderEditor({ after: savedFile, onSave: save });
  await screen.findByText(/下書きの確認に失敗しました/);
  type("A");
  expect(pane().getValue()).toBe("first\nsecond\n");
  expect(save).not.toHaveBeenCalled();
  expect(putDraft).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "下書きを再確認" }));
  const restore = await screen.findByRole("button", { name: "下書きを復元" });
  expect(document.activeElement).toBe(screen.getByText("下書きの内容"));
  fireEvent.click(restore);
  expect(
    screen.getByRole<HTMLSelectElement>("combobox", { name: "改行コード" })
      .value,
  ).toBe("CRLF");
  expect(save).not.toHaveBeenCalled();
  clickSave();
  expect(save.mock.lastCall?.[0]).toBe(savedDraft);
  await screen.findByText("保存済み");
});

it("ディスクが変わっていないと確認できた保存失敗は、元に戻すと未編集に戻る", async () => {
  vi.mocked(window.grove.invoke).mockImplementation(async (operation) => {
    if (operation === "write") throw Error("ENOSPC");
    if (operation === "read") return initial;
    return {};
  });
  const save = vi.fn(async (text: string) => {
    await saveBuffer(session, path, initial, text);
  });
  renderEditor({ onSave: save });
  await screen.findByText("保存済み");
  type("A");
  clickSave();
  await screen.findByText(/保存先の空き容量が不足しています/);
  expect(pane().getValue()).toBe("Afirst\nsecond\n");
  expect(screen.getByText("未保存")).toBeDefined();

  await act(() => pane().getModel()?.undo());
  expect(pane().getValue()).toBe(initial);
  expect(screen.getByText("保存済み")).toBeDefined();
  expect(save).toHaveBeenCalledOnce();
});

it("保存した変更を元に戻して保存すると、BOM を残して変更箇所を記録する", async () => {
  const original = "\uFEFFfirst\r\nsecond\r\n";
  const edited = "\uFEFFfirst\r\nAsecond\r\n";
  const save = vi.fn().mockResolvedValue(undefined);
  const view = renderEditor({ after: original, onSave: save });
  await screen.findByText("保存済み");
  act(() => pane().setPosition({ lineNumber: 2, column: 1 }));
  type("A");
  clickSave();
  await screen.findByText("保存済み");
  view.update({ after: edited });

  await act(() => pane().getModel()?.undo());
  expect(screen.getByText("未保存")).toBeDefined();
  clickSave();
  expect(save).toHaveBeenNthCalledWith(
    2,
    original,
    { line: 2, column: 1 },
    undefined,
  );
  await screen.findByText("保存済み");
});

it("改行コードの変更を保存でき、同じ編集を元に戻せる", async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  renderEditor({ onSave: save });
  await screen.findByText("保存済み");
  const endings = screen.getByRole<HTMLSelectElement>("combobox", {
    name: "改行コード",
  });
  fireEvent.change(endings, { target: { value: "CRLF" } });
  expect(screen.getByText("未保存")).toBeDefined();
  expect(endings.value).toBe("CRLF");
  await act(() => pane().getModel()?.undo());
  expect(screen.getByText("保存済み")).toBeDefined();
  expect(endings.value).toBe("LF");
  await act(() => pane().getModel()?.redo());
  clickSave();
  expect(save.mock.lastCall?.[0]).toBe("first\r\nsecond\r\n");
  await screen.findByText("保存済み");
});

it.each([
  ["first\r\nsecond\n", "改行混在"],
  ["first\rsecond\r", "CR"],
])(
  "元の改行コードが %s のファイルを正常に保存されたと表示しない",
  async (original, label) => {
    const save = vi.fn();
    renderEditor({ after: original, onSave: save });
    await screen.findByText("保存済み");
    expect(screen.getByText(label)).toBeDefined();
    type("A");
    clickSave();
    expect(
      screen.getByText(/元の改行を保つには外部エディターで保存してください/),
    ).toBeDefined();
    expect(screen.getByText("未保存")).toBeDefined();
    expect(pane().getValue()).toMatch(/^Afirst/);
    expect(save).not.toHaveBeenCalled();
  },
);

it("外部で変わった本文を保ったまま、利用者が確認した下書きだけを破棄する", async () => {
  const external = "external edit\n";
  const savedDraft = "my local edit\n";
  vi.mocked(getDraft).mockResolvedValueOnce({
    key: draftKey,
    base: initial,
    text: savedDraft,
    time: 1,
  });
  const confirmation = vi.spyOn(window, "confirm").mockReturnValue(true);
  const save = vi.fn();
  renderEditor({ after: external, onSave: save });
  await screen.findByText(/ディスクの内容が変わりました/);
  const draft = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "下書きの内容",
  });
  expect(draft.value).toBe(savedDraft);
  expect(screen.queryByRole("button", { name: "下書きを復元" })).toBeNull();
  type("A");
  expect(pane().getValue()).toBe(external);

  fireEvent.click(screen.getByRole("button", { name: "下書きを破棄" }));
  await screen.findByText("保存済み");
  expect(confirmation).toHaveBeenCalledOnce();
  expect(putDraft).toHaveBeenCalledExactlyOnceWith(
    draftKey,
    external,
    external,
  );
  expect(pane().getValue()).toBe(external);
  expect(save).not.toHaveBeenCalled();
});

it.each(["書き込み前", "書き込み後"])(
  "行ブックマークの処理が%sに失敗しても保存結果を伝える",
  async (when) => {
    const complete = vi.fn().mockImplementation(async () => {
      if (when === "書き込み後") throw Error("bookmark storage failed");
    });
    const prepare = vi.fn().mockImplementation(async () => {
      if (when === "書き込み前") throw Error("bookmark storage failed");
      return complete;
    });
    const store = {
      entries: [],
      loading: false,
      loadFailed: false,
      reload: vi.fn(),
      add: vi.fn().mockResolvedValue(true),
      isAvailable: () => true,
      prepareSave: prepare,
      rename: vi.fn(),
      remove: vi.fn(),
    } satisfies EditorLineBookmarkActions["store"];
    const write = vi.fn();
    const view = renderEditor({
      lineBookmarks: { store, finishJump: vi.fn(), recordJump: vi.fn() },
      onSave: async (text, _position, prepareBookmarks) => {
        const confirm = await prepareBookmarks?.();
        write(text);
        await confirm?.();
      },
    });
    await screen.findByText("保存済み");
    act(() => pane().setPosition({ lineNumber: 2, column: 1 }));
    fireEvent.click(
      screen.getByRole("button", { name: "現在行をブックマーク" }),
    );
    await act(async () => {});
    expect(store.add).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      path,
      initial,
      2,
    );
    act(() => pane().setPosition({ lineNumber: 1, column: 1 }));
    act(() => pane().trigger("keyboard", "paste", { text: "new line\n" }));
    clickSave();
    const changed = "new line\nfirst\nsecond\n";
    const message =
      when === "書き込み前"
        ? /行ブックマークの位置を記録できませんでした/
        : /行ブックマークの位置を確定できませんでした/;
    expect(await screen.findByText(message)).toBeDefined();
    await screen.findByText("保存済み");
    expect(write).toHaveBeenCalledExactlyOnceWith(changed);
    expect(prepare).toHaveBeenCalledExactlyOnceWith(
      path,
      changed,
      new Map([[store.add.mock.lastCall?.[0], 3]]),
    );
    view.unmount();
  },
);

it("行ブックマークが長く読み込まれない場合でも、了承して編集を再開できる", async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  const store = {
    entries: undefined,
    loading: true,
    loadFailed: false,
    reload: vi.fn(),
    add: vi.fn(),
    isAvailable: () => false,
    prepareSave: vi.fn(),
    rename: vi.fn(),
    remove: vi.fn(),
  } satisfies EditorLineBookmarkActions["store"];
  renderEditor({
    lineBookmarks: { store, finishJump: vi.fn(), recordJump: vi.fn() },
    onSave: save,
  });
  await screen.findByText("行ブックマークを読み込み中…");
  expect(
    screen.getByText(
      /読み込み前に編集すると、登録した行を追跡できないことがあります/,
    ),
  ).toBeDefined();
  type("A");
  expect(pane().getValue()).toBe(initial);
  fireEvent.click(
    screen.getByRole("button", { name: "ブックマークを待たずに編集" }),
  );
  await screen.findByText("保存済み");
  type("B");
  clickSave();
  expect(save.mock.lastCall?.[0]).toBe(`B${initial}`);
  await screen.findByText("保存済み");
});

it("読み取り専用の長い行では検索結果の抜粋を表示し、カーソルを動かすと閉じる", () => {
  renderEditor({
    onSave: undefined,
    after: `${"字".repeat(15_000)}対象\n`,
    location: {
      line: 1,
      column: 15_001,
      excerpt: { before: "字", match: "対象", after: "" },
    },
  });
  expect(screen.getByText("読み取り専用")).toBeDefined();
  expect(screen.getByText(/エディターの表示範囲外の一致/)).toBeDefined();
  expect(screen.getByText("対象", { selector: "mark" })).toBeDefined();
  expect(pane().getPosition()).toMatchObject({ lineNumber: 1, column: 15_001 });
  expect(screen.queryByRole("button", { name: "保存" })).toBeNull();
  act(() => pane().setPosition({ lineNumber: 1, column: 1 }));
  expect(screen.queryByText(/エディターの表示範囲外の一致/)).toBeNull();
});

it("複数のカーソルで編集すると、保存される本文に両方の変更が入る", async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  renderEditor({ after: "first match\nsecond match\n", onSave: save });
  await screen.findByText("保存済み");
  act(() => pane().setSelection(new Selection(1, 7, 1, 12)));
  fireEvent.click(screen.getByRole("button", { name: "複数カーソル" }));
  fireEvent.click(screen.getByRole("button", { name: "すべての一致を選択" }));
  expect(screen.getByText("カーソル 2 個")).toBeDefined();
  type("A");
  clickSave();
  expect(save).toHaveBeenCalledExactlyOnceWith(
    "first A\nsecond A\n",
    { line: 1, column: 7 },
    undefined,
  );
  await screen.findByText("保存済み");
});

const checkpoint = { rev: "123456789", label: "過去の編集", time: 1 };

function stubCheckpoint(historical: string, diskCheck: () => unknown) {
  vi.mocked(window.grove.invoke).mockImplementation(async (operation) => {
    if (operation === "checkpointFile")
      return { exists: true, text: historical };
    if (operation === "checkCheckpointReplacement") return diskCheck();
    return {};
  });
}

async function replaceWithCheckpoint() {
  fireEvent.click(screen.getByRole("button", { name: "ファイルの変更履歴" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "過去の本文で置き換え" }),
  );
}

it("履歴の本文は照合が成功してから編集中の本文に取り込み、元に戻せる", async () => {
  const historical = "committed\n";
  stubCheckpoint(historical, () => ({ transformed: false, disk: initial }));
  const save = vi.fn().mockResolvedValue(undefined);
  renderEditor({ onSave: save, historyPoints: [checkpoint] });
  await screen.findByText("保存済み");
  type("A");
  const originalEditor = pane();
  await replaceWithCheckpoint();
  await screen.findByText("未保存");
  expect(
    screen.queryByRole("dialog", { name: "ファイルの変更履歴" }),
  ).toBeNull();
  expect(originalEditor.getValue()).toBe(historical);
  expect(window.grove.invoke).toHaveBeenCalledWith(
    "checkCheckpointReplacement",
    session,
    checkpoint.rev,
    path,
  );
  expect(save).not.toHaveBeenCalled();
  await act(() => originalEditor.getModel()?.undo());
  expect(originalEditor.getValue()).toBe(`A${initial}`);
});

it.each([
  {
    reason: "Git の変換設定を確認できない",
    historical: "committed\n",
    diskCheck: () => ({ disk: initial }),
    message: /Git の変換設定を確認できないため/,
  },
  {
    reason: "Git の変換設定が変わった",
    historical: "committed\n",
    diskCheck: () => ({ disk: initial, transformed: true }),
    message: /Git の変換設定があるため/,
  },
  {
    reason: "ディスクの本文が変わった",
    historical: "committed\n",
    diskCheck: () => ({ disk: "external edit\n", transformed: false }),
    message: /ディスク上の内容を照合できません/,
  },
  {
    reason: "履歴の本文の BOM を保てない",
    historical: "\uFEFFcommitted\n",
    diskCheck: () => ({ disk: initial, transformed: false }),
    message: /改行コードや BOM を保ったまま取り込めません/,
  },
  {
    reason: "照合サービスに接続できない",
    historical: "committed\n",
    diskCheck: () => Promise.reject(Error("IPC unavailable")),
    message: /ディスク上の内容を照合できません/,
  },
])(
  "$reason 場合は履歴の比較を続けられ、編集中の本文が残る",
  async ({ historical, diskCheck, message }) => {
    stubCheckpoint(historical, diskCheck);
    const save = vi.fn();
    renderEditor({ onSave: save, historyPoints: [checkpoint] });
    await screen.findByText("保存済み");
    type("A");
    const originalEditor = pane();
    await replaceWithCheckpoint();
    expect(await screen.findByText(message)).toBeDefined();
    expect(
      screen.getByRole("dialog", { name: "ファイルの変更履歴" }),
    ).toBeDefined();
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", {
        name: "コピーする過去の本文",
      }).value,
    ).toBe(historical);
    expect(originalEditor.getValue()).toBe(`A${initial}`);
    expect(save).not.toHaveBeenCalled();
  },
);

it("履歴の本文を照合している間に比較画面を閉じると、後から照合が成功しても置き換えない", async () => {
  const check = deferred<{ disk: string; transformed: boolean }>();
  stubCheckpoint("committed\n", () => check.promise);
  renderEditor({ historyPoints: [checkpoint] });
  await screen.findByText("保存済み");
  type("A");
  const originalEditor = pane();
  await replaceWithCheckpoint();
  const dialog = screen.getByRole("dialog", { name: "ファイルの変更履歴" });
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "確認中…" }).disabled,
  ).toBe(true);
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(
    screen.queryByRole("dialog", { name: "ファイルの変更履歴" }),
  ).toBeNull();
  await act(() => check.resolve({ disk: initial, transformed: false }));
  expect(originalEditor.getValue()).toBe(`A${initial}`);
});

it("保存した応答が別セッションの同名ファイルを開いた後に届いても、そちらの本文と下書きに混ざらない", async () => {
  const committed = deferred<void>();
  const save = vi.fn().mockReturnValue(committed.promise);
  const view = renderEditor({ onSave: save });
  await screen.findByText("保存済み");
  type("A");
  clickSave();
  expect(screen.getByRole("button", { name: "保存中…" })).toBeDefined();

  const next = "second worktree\n";
  const saveNext = vi.fn().mockResolvedValue(undefined);
  view.update({ session: "next", after: next, onSave: saveNext });
  await screen.findByText("保存済み");
  type("B");
  vi.mocked(putDraft).mockClear();
  await act(() => committed.resolve());
  expect(screen.getByText("未保存")).toBeDefined();
  expect(save).toHaveBeenCalledOnce();
  expect(saveNext).not.toHaveBeenCalled();
  expect(vi.mocked(putDraft).mock.calls.some(([key]) => key === draftKey)).toBe(
    false,
  );
  clickSave();
  expect(saveNext.mock.lastCall?.[0]).toBe(`B${next}`);
  await screen.findByText("保存済み");
});

it("下書きの書き込みに失敗しても、編集中の本文を明示的に保存できる", async () => {
  vi.mocked(putDraft).mockRejectedValueOnce(
    Error("下書き用の空き容量がありません"),
  );
  const save = vi.fn().mockResolvedValue(undefined);
  renderEditor({ onSave: save });
  await screen.findByText("保存済み");
  type("A");
  await screen.findByText(/下書き用の空き容量がありません/);
  expect(screen.getByText("未保存")).toBeDefined();
  expect(pane().getValue()).toBe(`A${initial}`);
  expect(save).not.toHaveBeenCalled();
  clickSave();
  expect(save.mock.lastCall?.[0]).toBe(`A${initial}`);
  await screen.findByText("保存済み");
});

it("従来版が改行だけを正規化して残した下書きを、編集として復元しない", async () => {
  const original = "first\r\nsecond\n";
  vi.mocked(getDraft).mockResolvedValueOnce({
    key: draftKey,
    base: original,
    text: "first\nsecond\n",
    time: 1,
  });
  const save = vi.fn();
  renderEditor({ after: original, onSave: save });
  await screen.findByText("保存済み");
  expect(screen.getByText("改行混在")).toBeDefined();
  expect(screen.queryByRole("button", { name: "下書きを復元" })).toBeNull();
  expect(vi.mocked(putDraft).mock.lastCall?.slice(0, 4)).toEqual([
    draftKey,
    original,
    original,
    undefined,
  ]);
  expect(save).not.toHaveBeenCalled();
});

it("開いた直後にファイルを離れても閲覧位置を残さず、カーソルを置いた後は位置を記録できる", async () => {
  const viewPosition = createRef<() => EditorPoint | undefined>();
  renderEditor({ viewPosition });
  await screen.findByText("保存済み");
  expect(viewPosition.current?.()).toBeUndefined();
  act(() => {
    pane().layout({ width: 800, height: 600 });
    pane().focus();
    pane().setPosition({ lineNumber: 2, column: 3 });
  });
  expect(viewPosition.current?.()).toEqual({ line: 2, column: 3 });
});

it("照合を待つ間に別の編集が入ると、履歴の本文を取り込まず新しい編集を残す", async () => {
  const check = deferred<{ disk: string; transformed: boolean }>();
  stubCheckpoint("committed\n", () => check.promise);
  renderEditor({ historyPoints: [checkpoint] });
  await screen.findByText("保存済み");
  type("A");
  const originalEditor = pane();
  await replaceWithCheckpoint();
  await act(() => {
    originalEditor.trigger("keyboard", "type", { text: "B" });
    check.resolve({ disk: initial, transformed: false });
  });
  expect(
    await screen.findByText(/エディターの状態が変わりました/),
  ).toBeDefined();
  expect(originalEditor.getValue()).toBe(`AB${initial}`);
});

it.each([
  { file: "pnpm-lock.yaml", tool: "依存経路", label: "パッケージ名" },
  { file: "sample.xml", tool: "XPath", label: "XPath 3.1 の式" },
])(
  "$file で $tool を閉じると、本文の編集へ戻れる",
  async ({ file, tool, label }) => {
    renderEditor({ path: file });
    await screen.findByText("保存済み");
    fireEvent.click(screen.getByRole("button", { name: tool }));
    const panel = screen.getByRole("region", { name: tool });
    expect(document.activeElement).toBe(
      within(panel).getByRole("textbox", { name: label }),
    );
    fireEvent.click(within(panel).getByRole("button", { name: "閉じる" }));
    expect(screen.queryByRole("region", { name: tool })).toBeNull();
    expect(pane().hasTextFocus()).toBe(true);
    type("A");
    expect(pane().getValue()).toBe(`A${initial}`);
  },
);

it.each([
  {
    file: "run.js",
    text: "console.log('hello');\n",
    label: "Node.js を実行またはデバッグ",
  },
  {
    file: "Main.java",
    text: "class Main {}\n",
    label: "Java を実行またはデバッグ",
  },
])(
  "$file は保存が完了するまで実行またはデバッグを開始できない",
  async ({ file, text, label }) => {
    const finish = deferred<void>();
    const save = vi.fn().mockReturnValue(finish.promise);
    renderEditor({
      path: file,
      after: text,
      onSave: save,
      onNodeRunChange: vi.fn(),
      onJavaRunChange: vi.fn(),
    });
    await screen.findByText("保存済み");
    const launch = screen.getByRole<HTMLButtonElement>("button", {
      name: label,
    });
    expect(launch.disabled).toBe(false);
    type("A");
    expect(launch.disabled).toBe(true);
    clickSave();
    expect(launch.disabled).toBe(true);
    await act(() => finish.resolve());
    expect(launch.disabled).toBe(false);
  },
);

it("先に書き込んだ下書きの応答が追記後に届いても、追記が退避されたとは表示しない", async () => {
  const firstDraft = deferred<boolean>();
  const nextDraft = deferred<boolean>();
  vi.mocked(putDraft)
    .mockReturnValueOnce(firstDraft.promise)
    .mockReturnValueOnce(nextDraft.promise);
  renderEditor();
  await screen.findByText("保存済み");
  type("A");
  await waitFor(() => expect(putDraft).toHaveBeenCalledOnce());
  expect(vi.mocked(putDraft).mock.lastCall?.[2]).toBe(`A${initial}`);
  type("B");
  await act(() => firstDraft.resolve(true));
  expect(screen.getByText("未保存")).toBeDefined();
  expect(screen.queryByText("未保存・下書きあり")).toBeNull();
  await waitFor(() => expect(putDraft).toHaveBeenCalledTimes(2));
  expect(vi.mocked(putDraft).mock.lastCall?.[2]).toBe(`AB${initial}`);
  await act(() => nextDraft.resolve(true));
  expect(screen.getByText("未保存・下書きあり")).toBeDefined();
});

it("未保存の Java 宣言を開き同じ版の構造を再利用する", async () => {
  const source =
    "class Invoice {\r\n  /* 🧾 */ @Deprecated void total() {}\r\n}\r\n";
  const start = source.indexOf("@Deprecated");
  const end = source.indexOf("}", start) + 1;
  const inspect = vi.mocked(window.grove.invoke);
  inspect.mockImplementation(async (operation) =>
    operation === "javaFileStructure"
      ? {
          kind: "declarations",
          declarations: [{ name: "total", kind: 6, start, end, children: [] }],
        }
      : {},
  );
  renderEditor({ path: "Invoice.java", after: "class Invoice {}\r\n" });
  await screen.findByText("保存済み");
  act(() => pane().setValue(source));
  const toggle = screen.getByRole("button", { name: "構造ツリー" });
  const structureRequests = () =>
    inspect.mock.calls.filter(
      ([operation]) => operation === "javaFileStructure",
    );
  expect(structureRequests()).toEqual([]);
  fireEvent.click(toggle);
  fireEvent.click(await screen.findByRole("treeitem", { name: "total" }));
  expect(pane().getPosition()).toMatchObject({ lineNumber: 2, column: 12 });
  expect(pane().hasTextFocus()).toBe(true);
  expect(pane().getValue()).toBe(source);
  fireEvent.click(toggle);
  fireEvent.click(toggle);
  expect(await screen.findByRole("treeitem", { name: "total" })).toBeDefined();
  expect(structureRequests()).toEqual([
    ["javaFileStructure", expect.any(String), source, "Invoice.java"],
  ]);
});

it("Java の古い結果が編集やファイル移動後に届いても選び直せない", async () => {
  const old = deferred<unknown>();
  const skipped = deferred<unknown>();
  const cancelled = deferred<unknown>();
  const newest = deferred<unknown>();
  const response = (name: string) => ({
    kind: "declarations",
    declarations: [{ name, kind: 5, start: 0, end: 12, children: [] }],
  });
  const results = [old, skipped, cancelled, newest];
  const requested: unknown[][] = [];
  vi.mocked(window.grove.invoke).mockImplementation((operation, ...args) => {
    if (operation === "cancelJavaFileStructure")
      return Promise.reject(Error("Renderer request was interrupted"));
    if (operation !== "javaFileStructure") return Promise.resolve({});
    requested.push(args.slice(1));
    return results[requested.length - 1].promise;
  });

  const view = renderEditor({ path: "A.java", after: "class Old {}" });
  await screen.findByText("保存済み");
  const toggle = () => screen.getByRole("button", { name: "構造ツリー" });
  fireEvent.click(toggle());
  act(() => pane().setValue("class Edited {}"));
  await waitFor(() => expect(requested).toHaveLength(2));

  await act(() => skipped.resolve(response("Edited")));
  await screen.findByRole("treeitem", { name: "Edited" });
  fireEvent.click(toggle());
  fireEvent.click(toggle());
  await screen.findByRole("treeitem", { name: "Edited" });
  expect(requested).toHaveLength(2);
  await act(() => old.resolve({ kind: "cancelled" }));
  expect(screen.queryByRole("treeitem", { name: "Old" })).toBeNull();
  expect(screen.getByRole("treeitem", { name: "Edited" })).toBeDefined();

  act(() => pane().setValue("class Unfinished {}"));
  await waitFor(() => expect(requested).toHaveLength(3));
  view.update({ path: "B.java", after: "class Other {}" });
  await screen.findByText("保存済み");
  expect(screen.queryByRole("region", { name: "構造ツリー" })).toBeNull();
  expect(requested).toHaveLength(3);
  const requests = vi.mocked(window.grove.invoke).mock.calls;
  const oldView = requests.find(([key]) => key === "javaFileStructure")?.[1];
  expect(requests).toContainEqual(["cancelJavaFileStructure", oldView]);
  fireEvent.click(toggle());
  await act(() => newest.resolve(response("Other")));
  await screen.findByRole("treeitem", { name: "Other" });
  await act(() => cancelled.resolve(response("Unfinished")));
  expect(screen.queryByRole("treeitem", { name: "Unfinished" })).toBeNull();
  expect(requested).toEqual([
    ["class Old {}", "A.java"],
    ["class Edited {}", "A.java"],
    ["class Unfinished {}", "A.java"],
    ["class Other {}", "B.java"],
  ]);
});

it("Java の構造ツリーは失敗の理由を表示し、JDK が使えるようになると再試行できる", async () => {
  const responses = [
    { kind: "jdk" },
    { kind: "syntax" },
    { kind: "limit" },
    { kind: "cancelled" },
    Error("parser failure"),
    { kind: "declarations", declarations: [] },
  ];
  const invoke = vi.mocked(window.grove.invoke);
  invoke.mockImplementation(async (operation) => {
    if (operation !== "javaFileStructure") return {};
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return response;
  });

  renderEditor({ path: "Invoice.java", after: "class Invoice {}" });
  await screen.findByText("保存済み");
  fireEvent.click(screen.getByRole("button", { name: "構造ツリー" }));
  const retry = () => screen.getByRole("button", { name: "再試行" });
  await screen.findByText(/JDK 17 以降の java/);
  fireEvent.click(retry());
  await screen.findByText("Java の構文を確認してください。");
  fireEvent.click(retry());
  await screen.findByText("Java の構文を確認してください。");
  expect(responses).toHaveLength(4);

  act(() => pane().setValue("class Fixed {}"));
  await screen.findByText(/512 KiB を超える/);
  fireEvent.click(retry());
  await screen.findByText("構造を取得できません。");
  fireEvent.click(retry());
  await waitFor(() => expect(responses).toHaveLength(1));
  await screen.findByText("構造を取得できません。");
  fireEvent.click(retry());
  await screen.findByText("宣言がありません。");
  expect(screen.queryByRole("treeitem")).toBeNull();
});

it("上限を超える Java の本文は構造を解析する前に検査する", async () => {
  const source = " ".repeat(512 * 1024 + 1);
  renderEditor({ path: "Large.java", after: source });
  await screen.findByText("保存済み");
  fireEvent.click(screen.getByRole("button", { name: "構造ツリー" }));
  await screen.findByText(/512 KiB を超える/);
  expect(
    vi
      .mocked(window.grove.invoke)
      .mock.calls.some(([operation]) => operation === "javaFileStructure"),
  ).toBe(false);
});

it("TypeScript の構造ツリーを閉じると、編集中だった本文へフォーカスが戻る", async () => {
  const view = renderEditor({
    path: "main.ts",
    after: "const initial = 1;\n",
    setStructureTreeOpen: (open) => view.update({ structureTreeOpen: open }),
  });
  await screen.findByText("保存済み");
  type("A");
  fireEvent.click(screen.getByRole("button", { name: "構造ツリー" }));
  const tree = screen.getByRole("region", { name: "構造ツリー" });
  expect(document.activeElement).toBe(
    within(tree).getByRole("searchbox", { name: "名前で絞り込む" }),
  );
  fireEvent.click(within(tree).getByRole("button", { name: "閉じる" }));
  expect(screen.queryByRole("region", { name: "構造ツリー" })).toBeNull();
  expect(pane().hasTextFocus()).toBe(true);
  expect(pane().getValue()).toBe("Aconst initial = 1;\n");
  expect(screen.getByText("未保存")).toBeDefined();
});

it("次の一致を追加すると、同じ単語だけを選び一周しても重ねて選ばない", async () => {
  renderEditor({ after: "item items Item\nitem\n" });
  await screen.findByText("保存済み");
  act(() => pane().setPosition({ lineNumber: 1, column: 2 }));

  fireEvent.click(screen.getByRole("button", { name: "複数カーソル" }));
  for (let step = 0; step < 3; step++) {
    fireEvent.click(screen.getByRole("button", { name: "次の一致を追加" }));
    expect(pane().getSelections()).toEqual(
      step === 0
        ? [new Selection(1, 1, 1, 5)]
        : [new Selection(1, 1, 1, 5), new Selection(2, 1, 2, 5)],
    );
  }

  type("entry");
  expect(pane().getValue()).toBe("entry items Item\nentry\n");
});

it("部分文字列をすべて選ぶと、重なる先行候補より利用者の選択を維持する", async () => {
  renderEditor({ after: "aaaaa\naaa\n" });
  await screen.findByText("保存済み");
  act(() => pane().setSelection(new Selection(1, 5, 1, 2)));
  fireEvent.click(screen.getByRole("button", { name: "複数カーソル" }));
  fireEvent.click(screen.getByRole("button", { name: "すべての一致を選択" }));

  expect(pane().getSelections()).toEqual([
    new Selection(1, 5, 1, 2),
    new Selection(2, 1, 2, 4),
  ]);
  type("x");
  expect(pane().getValue()).toBe("axa\nx\n");
});

it("チェックポイントを切り替えると、遅れて届いた前の本文を表示しない", async () => {
  const slow = deferred<{ exists: boolean; text: string }>();
  const selected = { rev: "abcd0123456", label: "選んだ版", time: 2 };
  vi.mocked(window.grove.invoke).mockImplementation(
    async (operation, _session, revision) => {
      if (operation !== "checkpointFile") return {};
      if (revision === checkpoint.rev) return slow.promise;
      return { exists: true, text: "selected\n" };
    },
  );
  renderEditor({ historyPoints: [checkpoint, selected] });
  await screen.findByText("保存済み");
  fireEvent.click(screen.getByRole("button", { name: "ファイルの変更履歴" }));
  expect(screen.getByText("読み込み中…")).toBeDefined();
  fireEvent.change(screen.getByRole("combobox", { name: "チェックポイント" }), {
    target: { value: "1" },
  });
  const comparison = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "コピーする過去の本文",
  });
  await act(() => slow.resolve({ exists: true, text: "late\n" }));

  expect(comparison.value).toBe("selected\n");
  expect(window.grove.invoke).toHaveBeenCalledWith(
    "checkpointFile",
    session,
    selected.rev,
    path,
  );
});

it.each([
  {
    result: { exists: false },
    message: "この時点に同じパスのファイルがありません。",
  },
  {
    result: { exists: true, symlink: true },
    message: "この時点のパスはシンボリックリンクです。",
  },
  { result: undefined, message: "この時点のファイルを読み込めませんでした。" },
])("$message と表示し履歴から置き換えられない", async ({ result, message }) => {
  vi.mocked(window.grove.invoke).mockImplementation(async (operation) => {
    if (operation !== "checkpointFile") return {};
    if (!result) throw Error("read failed");
    return result;
  });
  renderEditor({ historyPoints: [checkpoint] });
  await screen.findByText("保存済み");
  fireEvent.click(screen.getByRole("button", { name: "ファイルの変更履歴" }));
  expect(
    (
      await within(
        screen.getByRole("dialog", { name: "ファイルの変更履歴" }),
      ).findByRole("alert")
    ).textContent,
  ).toBe(message);
  expect(
    screen.queryByRole("button", { name: "過去の本文で置き換え" }),
  ).toBeNull();
});

it.each([
  { historical: initial, notice: "本文に差分はありません。" },
  {
    historical: "first\r\nsecond\r\n",
    notice: "本文の違いは改行コードだけです。",
  },
])(
  "履歴と編集中の本文を比べて $notice と表示する",
  async ({ historical, notice }) => {
    stubCheckpoint(historical, () => ({ transformed: false, disk: initial }));
    renderEditor({ historyPoints: [checkpoint] });
    await screen.findByText("保存済み");
    fireEvent.click(screen.getByRole("button", { name: "ファイルの変更履歴" }));
    expect(await screen.findByText(notice)).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "過去の本文で置き換え" }),
    ).toBeNull();
  },
);

it.each([
  { blocked: "lfs", notice: /Git LFS のポインタ/ },
  { blocked: "unchecked", notice: /Git の変換設定を確認できないため/ },
  { blocked: "transformed", notice: /Git の変換設定があるため/ },
])(
  "置き換えが $blocked で拒否されてもチェックポイントの本文をコピーできる",
  async ({ blocked, notice }) => {
    vi.mocked(window.grove.invoke).mockImplementation(async (operation) =>
      operation === "checkpointFile"
        ? { exists: true, text: "snapshot\n", blocked }
        : {},
    );
    renderEditor({ historyPoints: [checkpoint] });
    await screen.findByText("保存済み");
    fireEvent.click(screen.getByRole("button", { name: "ファイルの変更履歴" }));
    expect(await screen.findByText(notice)).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "過去の本文で置き換え" }),
    ).toBeNull();
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", {
        name: "コピーする過去の本文",
      }).value,
    ).toBe("snapshot\n");
  },
);

it("ページを離れる直前に置いたカーソルを復元し、最初の入力で既存の行を書き換えない", async () => {
  const view = renderEditor({ after: "first\nsecond\nthird\n" });
  await screen.findByText("保存済み");
  act(() => pane().setSelection(new Selection(3, 1, 3, 5)));
  window.dispatchEvent(new Event("pagehide"));
  view.unmount();

  renderEditor({ after: "first\nse\n" });
  await screen.findByText("保存済み");
  expect(pane().getSelection()?.isEmpty()).toBe(true);
  expect(pane().getPosition()).toMatchObject({ lineNumber: 3, column: 1 });
  type("text");
  expect(pane().getValue()).toBe("first\nse\ntext");
});

it("描画上限より後ろの位置はサロゲートを分断せず抜粋で示し、次の移動で取り除く", async () => {
  const padding = "x".repeat(12_000);
  const location = { line: 1, column: padding.length + 1 };
  const view = renderEditor({ after: `${padding}💡 tail\n`, location });
  await screen.findByText("保存済み");
  expect(screen.getByText(/エディターの表示範囲外の位置/)).toBeDefined();
  expect(screen.getByText("💡", { selector: "mark" })).toBeDefined();
  expect(pane().getPosition()).toMatchObject({
    lineNumber: 1,
    column: location.column,
  });
  view.update({ location: { line: 1, column: 1 } });
  expect(screen.queryByText(/エディターの表示範囲外の位置/)).toBeNull();
  expect(pane().getPosition()).toMatchObject({ lineNumber: 1, column: 1 });
});

it("チェックポイントがまだない場合は、読み込みや置き換えを行わず空の履歴を示す", async () => {
  const invoke = vi.mocked(window.grove.invoke);
  renderEditor({ historyPoints: [] });
  await screen.findByText("保存済み");
  fireEvent.click(screen.getByRole("button", { name: "ファイルの変更履歴" }));
  const history = within(
    screen.getByRole("dialog", { name: "ファイルの変更履歴" }),
  );
  expect(
    history.getByText("このセッションにチェックポイントがありません。"),
  ).toBeDefined();
  expect(history.queryByRole("combobox")).toBeNull();
  expect(
    history.queryByRole("button", { name: "過去の本文で置き換え" }),
  ).toBeNull();
  fireEvent.click(history.getByText("閉じる", { selector: "button" }));
  expect(
    invoke.mock.calls.some(
      ([operation]) =>
        operation === "checkpointFile" ||
        operation === "checkCheckpointReplacement",
    ),
  ).toBe(false);
  expect(
    screen.queryByRole("dialog", { name: "ファイルの変更履歴" }),
  ).toBeNull();
  expect(pane().getValue()).toBe(initial);
});

it.each(["{", "{}", '[null,{"key":"irrelevant","lineNumber":0,"column":1}]'])(
  "保存されたカーソル位置が無効な場合も、初回の入力を本文に追加できる",
  async (saved) => {
    localStorage.setItem("grove.editor.positions", saved);
    renderEditor();
    await screen.findByText("保存済み");
    expect(pane().getPosition()).toMatchObject({ lineNumber: 1, column: 1 });
    type("text ");
    expect(pane().getValue()).toBe("text first\nsecond\n");
  },
);

it("空白では一致を追加せず、単語にカーソルを移すとその単語を選択できる", async () => {
  renderEditor({ after: "first   \nsecond\n" });
  await screen.findByText("保存済み");
  act(() => pane().setPosition({ lineNumber: 1, column: 8 }));
  fireEvent.click(screen.getByRole("button", { name: "複数カーソル" }));
  fireEvent.click(screen.getByRole("button", { name: "次の一致を追加" }));
  expect(pane().getSelections()).toEqual([new Selection(1, 8, 1, 8)]);

  act(() => pane().setPosition({ lineNumber: 2, column: 3 }));
  fireEvent.click(screen.getByRole("button", { name: "すべての一致を選択" }));
  expect(pane().getSelections()).toEqual([new Selection(2, 1, 2, 7)]);
  expect(pane().getValue()).toBe("first   \nsecond\n");
});

it("下書きの復元が一度失敗しても本文と下書きを保ち、もう一度復元できる", async () => {
  const draft = "local changes\n";
  vi.mocked(getDraft).mockResolvedValueOnce({
    key: draftKey,
    base: initial,
    text: draft,
    time: 1,
  });
  const save = vi.fn();
  renderEditor({ onSave: save });
  const restore = await screen.findByRole("button", { name: "下書きを復元" });
  const active = pane();
  vi.spyOn(active, "executeEdits").mockReturnValueOnce(false);

  fireEvent.click(restore);
  expect(screen.getByText("復元に失敗しました。")).toBeDefined();
  expect(active.getValue()).toBe(initial);
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "下書きの内容" })
      .value,
  ).toBe(draft);
  type("X");
  expect(active.getValue()).toBe(initial);
  expect(putDraft).not.toHaveBeenCalled();

  vi.mocked(putDraft).mockRejectedValueOnce(
    Error("下書きの保存領域が不足しています。"),
  );
  fireEvent.click(restore);
  expect(screen.queryByRole("button", { name: "下書きを復元" })).toBeNull();
  expect(active.getValue()).toBe(draft);
  expect(screen.queryByText("復元に失敗しました。")).toBeNull();
  expect(save).not.toHaveBeenCalled();
  expect(
    await screen.findByText(/下書きの保存領域が不足しています/),
  ).toBeDefined();
  expect(active.getValue()).toBe(draft);
});

it("履歴による置き換えをエディターが拒否した場合は編集中の本文を保ち、比較から再試行できる", async () => {
  const previous = "checked in\n";
  stubCheckpoint(previous, () => ({ transformed: false, disk: initial }));
  const save = vi.fn();
  renderEditor({ historyPoints: [checkpoint], onSave: save });
  await screen.findByText("保存済み");
  type("A");
  const active = pane();
  vi.spyOn(active, "executeEdits").mockReturnValueOnce(false);
  await replaceWithCheckpoint();
  const comparison = within(
    screen.getByRole("dialog", { name: "ファイルの変更履歴" }),
  );
  expect(
    await comparison.findByText("本文を取り込めませんでした。"),
  ).toBeDefined();
  expect(active.getValue()).toBe(`A${initial}`);
  fireEvent.click(
    comparison.getByRole("button", { name: "過去の本文で置き換え" }),
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "ファイルの変更履歴" }),
    ).toBeNull(),
  );
  expect(active.getValue()).toBe(previous);
  expect(save).not.toHaveBeenCalled();
});

it("選択した文だけを条件で囲み、適用した編集を一度で元に戻す", async () => {
  const before = "report();\ncontinueWork();\n";
  const save = vi.fn();
  renderEditor({ path: "report.js", after: before, onSave: save });
  await screen.findByText("保存済み");
  const filePane = pane();
  act(() => {
    filePane.getModel()?.updateOptions({ indentSize: 2, insertSpaces: true });
    filePane.setSelection(new Selection(1, 1, 2, 1));
  });

  fireEvent.click(screen.getByRole("button", { name: "選択範囲を囲む" }));
  fireEvent.change(screen.getByLabelText("条件式"), {
    target: { value: "ready" },
  });
  fireEvent.click(screen.getByRole("button", { name: "差分を確認" }));
  const apply = await screen.findByRole<HTMLButtonElement>("button", {
    name: "適用",
  });
  await waitFor(() => expect(apply.disabled).toBe(false));
  expect(filePane.getValue()).toBe(before);

  fireEvent.click(apply);
  expect(filePane.getValue()).toBe(
    "if (ready) {\n  report();\n}\ncontinueWork();\n",
  );
  expect(save).not.toHaveBeenCalled();
  await act(() => filePane.getModel()?.undo());
  expect(filePane.getValue()).toBe(before);
});

it.each(["本文", "選択範囲", "ディスクの内容", "Undo した本文の版"])(
  "差分を表示したあとに%sが変われば、古い編集を適用しない",
  async (changed) => {
    const before = "connect();\ncontinueWork();\n";
    const view = renderEditor({ path: "work.js", after: before });
    await screen.findByText("保存済み");
    const filePane = pane();
    act(() => filePane.setSelection(new Selection(1, 1, 2, 1)));
    fireEvent.click(screen.getByRole("button", { name: "選択範囲を囲む" }));
    fireEvent.change(screen.getByLabelText("条件式"), {
      target: { value: "ready" },
    });
    fireEvent.click(screen.getByRole("button", { name: "差分を確認" }));
    const apply = await screen.findByRole<HTMLButtonElement>("button", {
      name: "適用",
    });
    await waitFor(() => expect(apply.disabled).toBe(false));
    if (changed === "本文") {
      act(() =>
        filePane.getModel()?.applyEdits([
          {
            range: new Selection(2, 1, 2, 1),
            text: "// pending change\n",
          },
        ]),
      );
    } else if (changed === "選択範囲") {
      act(() => filePane.setSelection(new Selection(2, 1, 3, 1)));
    } else if (changed === "Undo した本文の版") {
      act(() => {
        filePane.pushUndoStop();
        filePane.executeEdits("new-edit", [
          { range: new Selection(2, 1, 2, 1), text: "log();\n" },
        ]);
        filePane.pushUndoStop();
      });
      await act(() => filePane.getModel()?.undo());
      act(() => filePane.setSelection(new Selection(1, 1, 2, 1)));
    } else view.update({ after: before + "log();\n" });
    const current =
      changed === "本文"
        ? "connect();\n// pending change\ncontinueWork();\n"
        : before;
    expect(filePane.getValue()).toBe(current);
    fireEvent.click(apply);
    const dialog = screen.getByRole("dialog", { name: "選択範囲を囲む" });
    expect(within(dialog).getByRole("alert").textContent).toContain(
      "本文または選択範囲が変わりました",
    );
    expect(screen.getByLabelText<HTMLInputElement>("条件式").value).toBe(
      "ready",
    );
    expect(filePane.getValue()).toBe(current);
  },
);

it("後処理の IME 変換中は差分へ進まず、確定後に後処理を保持する", async () => {
  const before = "connect();\n";
  renderEditor({ path: "work.ts", after: before });
  await screen.findByText("保存済み");
  const filePane = pane();
  act(() => filePane.setSelection(new Selection(1, 1, 2, 1)));
  fireEvent.click(screen.getByRole("button", { name: "選択範囲を囲む" }));
  fireEvent.change(screen.getByRole("combobox", { name: "囲み方" }), {
    target: { value: "finally" },
  });
  const cleanup = screen.getByLabelText<HTMLTextAreaElement>("後処理");
  fireEvent.compositionStart(cleanup);
  fireEvent.change(cleanup, { target: { value: "接続を解放する();" } });
  fireEvent.click(screen.getByRole("button", { name: "差分を確認" }));
  expect(screen.queryByRole("button", { name: "適用" })).toBeNull();
  fireEvent.compositionEnd(cleanup);
  fireEvent.click(screen.getByRole("button", { name: "差分を確認" }));
  const preview = await screen.findByRole("dialog", { name: "囲み込みの差分" });
  fireEvent.click(within(preview).getByRole("button", { name: "キャンセル" }));
  expect(screen.getByLabelText<HTMLTextAreaElement>("後処理").value).toBe(
    "接続を解放する();",
  );
  expect(filePane.getValue()).toBe(before);
});

it("解析の準備中に閉じた差分を、次に開いた入力ダイアログへ表示しない", async () => {
  renderEditor({ path: "work.js", after: "connect();\n" });
  await screen.findByText("保存済み");
  act(() => pane().setSelection(new Selection(1, 1, 2, 1)));
  const action = screen.getByRole("button", { name: "選択範囲を囲む" });
  fireEvent.click(action);
  const form = screen.getByRole("dialog", { name: "選択範囲を囲む" });
  fireEvent.change(within(form).getByLabelText("条件式"), {
    target: { value: "ready" },
  });
  fireEvent.click(within(form).getByRole("button", { name: "差分を確認" }));
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "差分を準備中…" })
      .disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
  fireEvent.click(action);
  await act(async () => {});
  expect(screen.queryByRole("dialog", { name: "囲み込みの差分" })).toBeNull();
  expect(screen.getByLabelText<HTMLInputElement>("条件式").value).toBe("");
  expect(pane().getValue()).toBe("connect();\n");
});

it("文が選択されていないか、複数選択がある場合は適用する文を推測しない", async () => {
  renderEditor({ path: "work.js", after: "connect();\nclose();\n" });
  await screen.findByText("保存済み");
  const filePane = pane();
  const action = screen.getByRole("button", { name: "選択範囲を囲む" });
  for (const selection of [
    [new Selection(1, 1, 1, 1)],
    [new Selection(1, 1, 1, 11), new Selection(2, 1, 2, 9)],
  ]) {
    act(() => filePane.setSelections(selection));
    fireEvent.click(action);
    const form = screen.getByRole("dialog", { name: "選択範囲を囲む" });
    fireEvent.change(within(form).getByLabelText("条件式"), {
      target: { value: "ready" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "差分を確認" }));
    expect(within(form).getByRole("alert").textContent).toContain(
      "完全な文を選択してください",
    );
    fireEvent.click(within(form).getByRole("button", { name: "キャンセル" }));
  }
  expect(filePane.getValue()).toBe("connect();\nclose();\n");
});

it("宣言の有効範囲が変わる選択には、やり直す方法を表示する", async () => {
  const before = "const connection = connect();\nconnection.close();\n";
  renderEditor({ path: "work.js", after: before });
  await screen.findByText("保存済み");
  const filePane = pane();
  act(() => filePane.setSelection(new Selection(1, 1, 2, 1)));
  fireEvent.click(screen.getByRole("button", { name: "選択範囲を囲む" }));
  const form = screen.getByRole("dialog", { name: "選択範囲を囲む" });
  fireEvent.change(within(form).getByLabelText("条件式"), {
    target: { value: "ready" },
  });
  fireEvent.click(within(form).getByRole("button", { name: "差分を確認" }));
  expect((await within(form).findByRole("alert")).textContent).toContain(
    "宣言を外して選択してください",
  );
  expect(filePane.getValue()).toBe(before);
});

it("本文の IME 変換中は囲むボタンへフォーカスを移さず、確定後に開ける", async () => {
  const before = "connect();\n";
  renderEditor({ path: "work.js", after: before });
  await screen.findByText("保存済み");
  const filePane = pane();
  act(() => filePane.setSelection(new Selection(1, 1, 2, 1)));
  const input = filePane.getDomNode()?.querySelector("textarea");
  if (!input) throw Error("Monaco の入力欄がありません。");
  act(() => filePane.focus());
  fireEvent.compositionStart(input);
  const open = screen.getByRole("button", { name: "選択範囲を囲む" });
  expect(fireEvent.pointerDown(open)).toBe(false);
  expect(document.activeElement).toBe(input);
  fireEvent.click(open);
  expect(screen.queryByRole("dialog", { name: "選択範囲を囲む" })).toBeNull();
  expect(filePane.getValue()).toBe(before);
  fireEvent.compositionEnd(input);
  expect(fireEvent.pointerDown(open)).toBe(true);
  fireEvent.click(open);
  expect(screen.getByRole("dialog", { name: "選択範囲を囲む" })).toBeDefined();
});

it("準備を始める前に別の文を選んだ場合は、選択し直す方法を表示する", async () => {
  const before = "connect();\nclose();\n";
  renderEditor({ path: "work.js", after: before });
  await screen.findByText("保存済み");
  const filePane = pane();
  act(() => filePane.setSelection(new Selection(1, 1, 2, 1)));
  fireEvent.click(screen.getByRole("button", { name: "選択範囲を囲む" }));
  const form = screen.getByRole("dialog", { name: "選択範囲を囲む" });
  const input = within(form).getByLabelText<HTMLInputElement>("条件式");
  fireEvent.change(input, { target: { value: "ready" } });
  act(() => filePane.setSelection(new Selection(2, 1, 3, 1)));
  fireEvent.click(within(form).getByRole("button", { name: "差分を確認" }));
  expect(within(form).getByRole("alert").textContent).toContain(
    "選び直してください",
  );
  expect(input.value).toBe("ready");
  expect(filePane.getValue()).toBe(before);
});

it("解析を読み込めなかった場合は入力を保持し、再試行で差分を確認できる", async () => {
  const before = "connect();\n";
  renderEditor({ path: "work.js", after: before });
  await screen.findByText("保存済み");
  const filePane = pane();
  act(() => filePane.setSelection(new Selection(1, 1, 2, 1)));
  fireEvent.click(screen.getByRole("button", { name: "選択範囲を囲む" }));
  const form = screen.getByRole("dialog", { name: "選択範囲を囲む" });
  const input = within(form).getByLabelText<HTMLInputElement>("条件式");
  fireEvent.change(input, { target: { value: "ready" } });
  const review = within(form).getByRole<HTMLButtonElement>("button", {
    name: "差分を確認",
  });
  vi.doMock("./surroundText.ts", () => {
    throw Error("試験用のモジュール読み込みエラー");
  });
  try {
    fireEvent.click(review);
    expect((await within(form).findByRole("alert")).textContent).toContain(
      "解析を読み込めませんでした",
    );
    expect(review.disabled).toBe(false);
    expect(input.value).toBe("ready");
    expect(filePane.getValue()).toBe(before);
  } finally {
    vi.doUnmock("./surroundText.ts");
  }
  fireEvent.click(review);
  const preview = await screen.findByRole("dialog", { name: "囲み込みの差分" });
  const apply = within(preview).getByRole<HTMLButtonElement>("button", {
    name: "適用",
  });
  await waitFor(() => expect(apply.disabled).toBe(false));
  fireEvent.click(apply);
  expect(filePane.getValue()).toMatch(
    /^if \(ready\) \{\n +connect\(\);\n\}\n$/,
  );
});

it("差分を準備している間に別の文を選んだ場合は表示を止める", async () => {
  const before = "connect();\nclose();\n";
  renderEditor({ path: "work.js", after: before });
  await screen.findByText("保存済み");
  const filePane = pane();
  act(() => filePane.setSelection(new Selection(1, 1, 2, 1)));
  fireEvent.click(screen.getByRole("button", { name: "選択範囲を囲む" }));
  const form = screen.getByRole("dialog", { name: "選択範囲を囲む" });
  fireEvent.change(within(form).getByLabelText("条件式"), {
    target: { value: "ready" },
  });
  fireEvent.click(within(form).getByRole("button", { name: "差分を確認" }));
  act(() => filePane.setSelection(new Selection(2, 1, 3, 1)));
  expect((await within(form).findByRole("alert")).textContent).toContain(
    "選択範囲が変わりました",
  );
  expect(filePane.getValue()).toBe(before);
});

it("後置テンプレートで条件文を展開し、一度の Undo で展開前に戻す", async () => {
  renderEditor({
    path: "sample.ts",
    after: "function run() {\n  ready()\n}\n",
  });
  await screen.findByText("保存済み");

  const active = pane();
  act(() => active.setPosition({ lineNumber: 2, column: 10 }));
  type(".if");
  await act(() => active.getAction("grove.file.expandPostfix")?.run());

  expect(active.getModel()?.getValue()).toBe(
    "function run() {\n  if (ready()) {\n    \n  }\n}\n",
  );
  expect(active.getPosition()).toMatchObject({ lineNumber: 3, column: 5 });
  expect(screen.getByText("未保存")).toBeDefined();

  await act(() => active.getModel()?.undo());
  expect(active.getModel()?.getValue()).toBe(
    "function run() {\n  ready().if\n}\n",
  );
  expect(active.getPosition()).toMatchObject({ lineNumber: 2, column: 13 });
});

it("解析待ちにカーソルを移動して戻したときは展開を取り消す", async () => {
  renderEditor({ path: "sample.ts", after: "ready().if;\nready().if;\n" });
  await screen.findByText("保存済み");

  const active = pane();
  act(() => active.setPosition({ lineNumber: 1, column: 11 }));
  await act(async () => {
    const pending = active.getAction("grove.file.expandPostfix")?.run();
    active.setPosition({ lineNumber: 2, column: 11 });
    active.setPosition({ lineNumber: 1, column: 11 });
    await pending;
  });
  expect(active.getModel()?.getValue()).toBe("ready().if;\nready().if;\n");
});

it("解析中に別の行が編集されたら後置テンプレートの古い応答を適用しない", async () => {
  renderEditor({ path: "sample.ts", after: "ready().if;\nold();\n" });
  await screen.findByText("保存済み");

  const active = pane();
  act(() => active.setPosition({ lineNumber: 1, column: 11 }));
  await act(async () => {
    const pending = active.getAction("grove.file.expandPostfix")?.run();
    active
      .getModel()
      ?.applyEdits([{ range: new Selection(2, 1, 2, 4), text: "latest" }]);
    await pending;
  });
  expect(active.getModel()?.getValue()).toBe("ready().if;\nlatest();\n");
  expect(postfixWorker.terminate).toHaveBeenCalledOnce();
  await act(() => active.getAction("grove.file.expandPostfix")?.run());
  expect(active.getModel()?.getValue()).toMatch(
    /^if \(ready\(\)\) \{[\s\S]+latest\(\);\n$/u,
  );
});

it.each([
  ["選択範囲", [new Selection(1, 1, 1, 11)]],
  [
    "複数のカーソル",
    [new Selection(1, 11, 1, 11), new Selection(2, 11, 2, 11)],
  ],
])(
  "%sがあるときは後置テンプレートで編集中の式文を書き換えない",
  async (_scenario, selections) => {
    const after = "ready().if;\nready().if;\n";
    renderEditor({ path: "sample.js", after });
    await screen.findByText("保存済み");

    const active = pane();
    act(() => active.setSelections(selections));
    await act(() => active.getAction("grove.file.expandPostfix")?.run());
    expect(screen.getByText(/カーソルを1つにして展開/)).toBeDefined();
    expect(active.getModel()?.getValue()).toBe(after);
  },
);

it("解析の入力上限を超える本文では式を変更せず操作方法を伝える", async () => {
  const after = "ready().if;\n/*" + "x".repeat(512 * 1024) + "*/";
  renderEditor({ path: "sample.ts", after });
  await screen.findByText("保存済み");

  const active = pane();
  act(() => active.setPosition({ lineNumber: 1, column: 11 }));
  await act(() => active.getAction("grove.file.expandPostfix")?.run());
  expect(screen.getByText(/本文が大きすぎて展開できません/)).toBeDefined();
  expect(active.getModel()?.getValue()).toBe(after);
});

it.each([
  ["Worker を起動できない", "start"],
  ["Worker に本文を送れない", "send"],
  ["Worker が解析に失敗した", "error"],
  ["Worker の応答を受信できない", "messageerror"],
  ["Worker の編集範囲が本文にない", "reply"],
] as const)(
  "%s場合は後置テンプレートの再試行を案内する",
  async (_scenario, fault) => {
    const after = "ready().if;\n";
    renderEditor({ path: "sample.ts", after });
    await screen.findByText("保存済み");

    const active = pane();
    act(() => active.setPosition({ lineNumber: 1, column: 11 }));
    postfixWorker.fault = fault;
    await act(() => active.getAction("grove.file.expandPostfix")?.run());
    expect(screen.getByText(/本文を解析できませんでした/)).toBeDefined();
    expect(active.getModel()?.getValue()).toBe(after);
  },
);

it("解析が時間内に終わらなければ編集中の式を残して再試行を案内する", async () => {
  const after = "ready().if;\n";
  renderEditor({ path: "sample.ts", after });
  await screen.findByText("保存済み");

  const active = pane();
  act(() => active.setPosition({ lineNumber: 1, column: 11 }));
  postfixWorker.fault = "timeout";
  vi.useFakeTimers();
  try {
    await act(async () => {
      const result = active.getAction("grove.file.expandPostfix")?.run();
      await vi.advanceTimersByTimeAsync(2_000);
      await result;
    });
    expect(
      screen.getByText(/時間内に本文を解析できませんでした/),
    ).toBeDefined();
    expect(active.getModel()?.getValue()).toBe(after);
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  ["別のメンバー名の直後", "ready().enabled;", 16],
  ["引数の内部", "report(ready().if);", 18],
])("%sでは位置を見直せるように案内する", async (_scenario, after, column) => {
  renderEditor({ path: "sample.ts", after });
  await screen.findByText("保存済み");

  const active = pane();
  act(() => active.setPosition({ lineNumber: 1, column }));
  await act(() => active.getAction("grove.file.expandPostfix")?.run());
  expect(
    screen.getByText(/展開できません。ファイルの構文を確認/),
  ).toBeDefined();
  expect(active.getModel()?.getValue()).toBe(after);
});

it("応答前に読み取り専用になった本文を後置テンプレートで変更しない", async () => {
  const after = "ready().if;\n";
  renderEditor({ path: "sample.ts", after });
  await screen.findByText("保存済み");

  const active = pane();
  act(() => active.setPosition({ lineNumber: 1, column: 11 }));
  await act(async () => {
    const result = active.getAction("grove.file.expandPostfix")?.run();
    active.updateOptions({ readOnly: true });
    await result;
  });
  expect(active.getModel()?.getValue()).toBe(after);
});

it.each(["Escape", "構文検索ボタン"])(
  "Kotlin の検索中に %s で閉じると本文に戻り、取り消し要求が失敗しても次の検索を送れる",
  async (method) => {
    const reply = deferred<{ kind: "sourceSyntax" }>();
    const invoke = vi.mocked(window.grove.invoke);
    invoke.mockImplementation(async (operation, ...args) => {
      if (operation === "searchKotlinCodePattern") {
        if (args[3] === "other()")
          return { kind: "matches", matches: [], limited: false };
        return reply.promise;
      }
      if (operation === "cancelKotlinCodePattern") throw Error("応答消失");
      return {};
    });
    renderEditor({ path: "Main.kt", after: "val a = build()" });
    await screen.findByText("保存済み");
    const trigger = screen.getByRole("button", { name: "構文検索" });
    fireEvent.click(trigger);
    const field = screen.getByRole("textbox", { name: "検索式" });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "build()" } });
    fireEvent.keyDown(field, { key: "Enter", metaKey: true });
    const request = invoke.mock.calls.find(
      ([operation]) => operation === "searchKotlinCodePattern",
    );
    expect(request).toEqual([
      "searchKotlinCodePattern",
      session,
      expect.any(String),
      "val a = build()",
      "build()",
    ]);
    if (method === "Escape") fireEvent.keyDown(field, { key: "Escape" });
    else fireEvent.click(trigger);
    expect(invoke).toHaveBeenCalledWith(
      "cancelKotlinCodePattern",
      request?.[2],
    );
    expect(pane().hasTextFocus()).toBe(true);
    expect(screen.queryByRole("region", { name: "構文検索" })).toBeNull();
    fireEvent.click(trigger);
    const next = screen.getByRole("textbox", { name: "検索式" });
    fireEvent.change(next, { target: { value: "other()" } });
    fireEvent.keyDown(next, { key: "Enter", ctrlKey: true });
    const panel = within(screen.getByRole("region", { name: "構文検索" }));
    await panel.findByText("0 件");
    await act(async () => reply.resolve({ kind: "sourceSyntax" }));
    expect(document.activeElement).toBe(next);
    expect(panel.getByText("0 件")).toBeTruthy();
  },
);

const jspPath = "orders/src/main/webapp/order.jsp";
const jspSource = '<jsp:useBean id="order" class="shop.Order"/>';
const jspBeanTitle = "JSP の Bean 宣言を探す";
const jspTargetPath = "orders/src/main/java/shop/Order.java";

it.each([
  {
    reason: "Escape",
    nextSource: jspSource,
    nextLine: 1,
    stop: (panel: HTMLElement) => {
      fireEvent.keyDown(panel, { key: "Escape", isComposing: true });
      expect(panel.isConnected).toBe(true);
      fireEvent.keyDown(panel, { key: "Escape" });
      expect(pane().hasTextFocus()).toBe(true);
    },
  },
  {
    reason: "本文の更新",
    nextSource: "\n" + jspSource.replace("shop.Order", "shop.Other"),
    nextLine: 2,
    stop: (_panel: HTMLElement, source: string) => {
      act(() => pane().setValue(source));
    },
  },
])(
  "JSP の Bean 検索を $reason で中止すると、遅れて届いた候補で再検索の結果を上書きしない",
  async ({ stop, nextSource, nextLine }) => {
    vi.stubGlobal("crypto", webcrypto);
    const previous = deferred<unknown>();
    const invoke = vi.mocked(window.grove.invoke);
    const search = vi
      .fn()
      .mockReturnValueOnce(previous.promise)
      .mockResolvedValue({ kind: "missing" });
    invoke.mockImplementation(async (operation, ...args) => {
      if (operation === "jspBean") return search(...args);
      if (operation === "cancelJspBean") throw Error("取り消し応答の消失");
      return {};
    });

    const view = renderEditor({
      path: jspPath,
      after: jspSource,
      onSave: async (after): Promise<void> => {
        view.update({ after });
      },
    });
    await screen.findByText("保存済み");
    const column = jspSource.indexOf("shop.Order") + 1;
    act(() => pane().setPosition({ lineNumber: 1, column }));
    const trigger = screen.getByRole("button", { name: jspBeanTitle });
    fireEvent.click(trigger);
    const panel = screen.getByRole("region", { name: jspBeanTitle });
    expect(panel.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(panel);
    await waitFor(() => expect(search).toHaveBeenCalledTimes(1));
    const requestId: unknown = search.mock.calls[0][5];
    expect(search).toHaveBeenCalledWith(
      session,
      jspPath,
      createHash("sha256").update(jspSource).digest("hex"),
      1,
      column,
      expect.any(String),
    );

    stop(panel, nextSource);
    expect(invoke).toHaveBeenCalledWith("cancelJspBean", session, requestId);
    expect(screen.queryByRole("region", { name: jspBeanTitle })).toBeNull();

    if (nextSource !== jspSource) {
      clickSave();
      await screen.findByText("保存済み");
    }
    const nextColumn = column + 1;
    act(() => pane().setPosition({ lineNumber: nextLine, column: nextColumn }));
    fireEvent.click(screen.getByRole("button", { name: jspBeanTitle }));
    const nextPanel = screen.getByRole("region", { name: jspBeanTitle });
    const missing = await within(nextPanel).findByText(
      /同じモジュールに型の宣言が見つかりません/,
    );
    expect(search).toHaveBeenCalledTimes(2);
    expect(search).toHaveBeenNthCalledWith(
      2,
      session,
      jspPath,
      createHash("sha256").update(nextSource).digest("hex"),
      nextLine,
      nextColumn,
      expect.any(String),
    );
    const secondRequestId: unknown = search.mock.calls[1][5];
    expect(secondRequestId).not.toEqual(requestId);
    await act(async () =>
      previous.resolve({
        kind: "found",
        location: { session, path: jspTargetPath, line: 2, column: 1 },
      }),
    );
    expect(missing.isConnected).toBe(true);
    expect(
      screen.queryByRole("button", { name: /Java 宣言を開く/ }),
    ).toBeNull();
  },
);

it.each([
  [
    "JDK の検出失敗",
    { kind: "jdk" },
    "Java の宣言を探すには JDK 17 以降が必要です。",
  ],
  [
    "解析タイムアウト",
    { kind: "timeout" },
    /制限時間を超えました。閉じてから探し直してください/,
  ],
  [
    "IPC の応答消失",
    new Error("IPC 応答の消失"),
    "JSP または Java ソースを読み込めませんでした。",
  ],
] as const)(
  "JSP の Bean 検索で %s を案内し、閉じて探し直せる",
  async (_reason, failure, message) => {
    vi.stubGlobal("crypto", webcrypto);
    const location = { session, path: jspTargetPath, line: 2, column: 1 };
    const invoke = vi.mocked(window.grove.invoke);
    const search = vi.fn().mockResolvedValue({ kind: "found", location });
    if (failure instanceof Error) search.mockRejectedValueOnce(failure);
    else search.mockResolvedValueOnce(failure);
    invoke.mockImplementation(async (operation) =>
      operation === "jspBean" ? search() : {},
    );
    const openLocation = vi.fn().mockResolvedValue(true);

    renderEditor({ path: jspPath, after: jspSource, openLocation });
    await screen.findByText("保存済み");
    act(() =>
      pane().setPosition({
        lineNumber: 1,
        column: jspSource.indexOf("shop.Order") + 1,
      }),
    );
    const trigger = screen.getByRole("button", { name: jspBeanTitle });
    fireEvent.click(trigger);
    const panel = within(screen.getByRole("region", { name: jspBeanTitle }));
    expect(await panel.findByText(message)).toBeDefined();
    expect(panel.queryByRole("button", { name: /Java 宣言を開く/ })).toBeNull();
    expect(openLocation).not.toHaveBeenCalled();

    fireEvent.click(panel.getByRole("button", { name: "閉じる" }));
    expect(pane().hasTextFocus()).toBe(true);
    fireEvent.click(trigger);
    const candidate = await screen.findByRole("button", {
      name: `Java 宣言を開く ${jspTargetPath}`,
    });
    expect(document.activeElement).toBe(candidate);
    fireEvent.click(candidate);
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: jspBeanTitle })).toBeNull(),
    );
    expect(openLocation).toHaveBeenCalledOnce();
    expect(openLocation.mock.calls[0][0]).toEqual(location);
  },
);

it("YAML のファイル操作からアンカーの一覧を開き、閉じても本文が残る", async () => {
  renderEditor({ path: "settings.yml" });
  await screen.findByText("保存済み");
  const action = screen.getByRole("button", { name: "YAML アンカー" });
  fireEvent.click(action);
  const dialog = screen.getByRole("dialog", { name: "YAML アンカー" });
  fireEvent.click(within(dialog).getByRole("button", { name: "本文に戻る" }));
  expect(screen.queryByRole("dialog", { name: "YAML アンカー" })).toBeNull();
  expect(pane().getValue()).toBe(initial);
});

class AnchorWorker {
  onmessage?: (event: MessageEvent) => void;
  onerror?: () => void;
  onmessageerror?: () => void;
  terminate = vi.fn();
  postMessage = vi.fn();
}

it("YAML のアンカー解析をやり直し、本文が変われば古い候補を破棄する", async () => {
  renderEditor({ path: "settings.yaml", after: "a: &a red\nb: 42\n" });
  await screen.findByText("保存済み");
  const workers: AnchorWorker[] = [];
  vi.stubGlobal(
    "Worker",
    class extends AnchorWorker {
      constructor() {
        super();
        workers.push(this);
      }
    },
  );
  const action = screen.getByRole("button", { name: "YAML アンカー" });
  fireEvent.click(action);
  expect(workers[0].postMessage).toHaveBeenCalledWith("a: &a red\nb: 42\n");
  act(() => workers[0].onerror?.());
  expect(
    within(screen.getByRole("dialog", { name: "YAML アンカー" })).getByRole(
      "alert",
    ).textContent,
  ).toContain("解析できません");
  fireEvent.click(screen.getByRole("button", { name: "再試行" }));
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  const stale = workers[1].onmessage;
  type("xy");
  expect(workers[1].terminate).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog", { name: "YAML アンカー" })).toBeNull();
  fireEvent.click(action);
  act(() => stale?.(new MessageEvent("message", { data: { kind: "limit" } })));
  expect(screen.queryByText(/10,000/)).toBeNull();
  act(() =>
    workers[2].onmessage?.(
      new MessageEvent("message", {
        data: {
          kind: "ready",
          anchors: [
            { name: "a", start: 5, end: 7, document: 1, references: [] },
          ],
          invalidDocuments: [],
          unresolved: [],
        },
      }),
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: /未使用 &a/ }));
  expect(pane().getSelection()?.startColumn).toBe(6);
  expect(pane().getSelection()?.endColumn).toBe(8);
});

it("YAML の解析が上限を超えたときは部分的な一覧を出さず、Escape で本文に戻る", async () => {
  renderEditor({ path: "values.yml" });
  await screen.findByText("保存済み");
  const action = screen.getByRole("button", { name: "YAML アンカー" });
  const worker = new AnchorWorker();
  vi.stubGlobal(
    "Worker",
    class {
      constructor() {
        return worker;
      }
    },
  );
  const length = vi
    .spyOn(pane().getModel()!, "getValueLength")
    .mockReturnValue(524289);
  fireEvent.click(action);
  const dialog = () => screen.getByRole("dialog", { name: "YAML アンカー" });
  expect(within(dialog()).getByRole("alert").textContent).toContain("524,288");
  expect(worker.postMessage).not.toHaveBeenCalled();
  length.mockRestore();
  fireEvent(dialog(), new Event("cancel", { cancelable: true }));
  await waitFor(() => expect(pane().hasTextFocus()).toBe(true));
  fireEvent.click(action);
  act(() =>
    worker.onmessage?.(
      new MessageEvent("message", { data: { kind: "limit" } }),
    ),
  );
  expect(within(dialog()).getByRole("alert").textContent).toContain("10,000");
  expect(within(dialog()).queryByRole("list")).toBeNull();
});

it("YAML の長い行で描画されない参照を選ぶと本文に抜粋を表示する", async () => {
  const prefix = "items: [" + " ".repeat(10100);
  renderEditor({ path: "long.yml", after: prefix + "*shared]" });
  await screen.findByText("保存済み");
  const worker = new AnchorWorker();
  vi.stubGlobal(
    "Worker",
    class {
      constructor() {
        return worker;
      }
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "YAML アンカー" }));
  act(() =>
    worker.onmessage?.(
      new MessageEvent("message", {
        data: {
          kind: "ready",
          anchors: [],
          invalidDocuments: [],
          unresolved: [
            {
              name: "shared",
              start: prefix.length,
              end: prefix.length + 7,
              document: 1,
            },
          ],
        },
      }),
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: /未解決 \*shared/ }));
  expect(screen.getByText(/エディターの表示範囲外の一致/)).toBeTruthy();
  expect(screen.getByText("*shared", { selector: "mark" })).toBeTruthy();
});

it("ファイル一覧がなくても選択を残したまま貼り付け用の比較欄を開き、閉じると本文に戻る", async () => {
  renderEditor({ projectFiles: undefined });
  await screen.findByText("保存済み");
  type("未保存の変更");
  const source = pane();
  const range = new Selection(1, 1, 1, 4);
  act(() => source.setSelection(range));
  fireEvent.click(screen.getByRole("button", { name: "このファイルの操作" }));
  fireEvent.click(
    screen.getByRole("button", { name: "貼り付けたテキストと比較" }),
  );
  const dialog = within(
    screen.getByRole("dialog", { name: "貼り付けたテキストと比較" }),
  );
  const input = dialog.getByRole("textbox", { name: "貼り付けるテキスト" });
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "比較したい内容" } });
  fireEvent.click(dialog.getByRole("button", { name: "比較を閉じる" }));
  expect(source.getSelection()).toEqual(range);
  expect(source.getValue()).toBe("未保存の変更" + initial);
  expect(source.hasTextFocus()).toBe(true);
});

it("貼り付けとの全文比較で未保存の原稿の BOM を維持する", async () => {
  renderEditor({ after: "\uFEFFprice\r\n" });
  await screen.findByText("保存済み");
  type("new ");
  fireEvent.click(screen.getByRole("button", { name: "このファイルの操作" }));
  fireEvent.click(
    screen.getByRole("button", { name: "貼り付けたテキストと比較" }),
  );
  const dialog = within(
    screen.getByRole("dialog", { name: "貼り付けたテキストと比較" }),
  );
  fireEvent.change(
    dialog.getByRole("textbox", { name: "貼り付けるテキスト" }),
    { target: { value: "price" } },
  );
  fireEvent.click(dialog.getByRole("button", { name: "比較" }));
  expect(dialog.getByText(/編集中の全文.*BOM あり/)).toBeTruthy();
  expect(
    editor.getDiffEditors()[0].getModel()?.modified.getValue(undefined, true),
  ).toBe("\uFEFFnew price\n");
});
