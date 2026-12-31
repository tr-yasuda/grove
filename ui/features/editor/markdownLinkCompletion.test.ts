import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import type { LinkReply } from "./markdownLink.worker.ts";
import type {
  editor,
  languages,
  CancellationToken,
  Position,
} from "monaco-editor/editor/editor.api.js";
import {
  registerMarkdownLinkCompletion,
  requestMarkdownLinks,
} from "./markdownLinkCompletion.ts";
import { call } from "../../shared/bridge.ts";
const register = vi.hoisted(() =>
  vi.fn<
    (
      selector: unknown,
      provider: languages.CompletionItemProvider,
    ) => { dispose(): void }
  >(),
);
vi.mock("monaco-editor/editor/editor.api.js", () => ({
  KeyCode: { Space: 10, Escape: 9 },
  KeyMod: { CtrlCmd: 2048, WinCtrl: 256 },
  languages: {
    registerCompletionItemProvider: register,
    CompletionItemKind: { Reference: 1, File: 2 },
  },
  Range: {
    fromPositions: (start: Position, end: Position) => [
      start.column,
      end.column,
    ],
  },
}));
vi.mock("../../shared/bridge.ts", () => ({ call: vi.fn() }));
const port = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
  send: vi.fn(),
  receive: undefined as
    | ((event: { data: LinkReply }) => Promise<void>)
    | undefined,
  error: undefined as (() => void) | undefined,
}));
vi.mock("./markdownLink.worker.ts?worker", () => ({
  default: class {
    constructor() {
      port.start();
    }
    set onmessage(handler: typeof port.receive) {
      port.receive = handler;
    }
    set onerror(handler: typeof port.error) {
      port.error = handler;
    }
    terminate = port.stop;
    postMessage = port.send;
  },
}));
afterEach(() => vi.resetAllMocks());
const request = {
  path: "a.md",
  source: "[b](b.md#)",
  offset: 9,
  files: ["a.md", "b.md", "logo.png"],
};
it("補完の中止後に保存済み文書を受け取っても再解析しない", async () => {
  const response = deferred<string>();
  vi.mocked(call).mockReturnValueOnce(response.promise);
  const controller = new AbortController();
  const task = requestMarkdownLinks(request, "session", controller.signal);
  const read = port.receive?.({ data: { kind: "read", path: "b.md" } });
  expect(call).toHaveBeenCalledExactlyOnceWith(
    "read",
    "session",
    "b.md",
    524288,
  );
  controller.abort();
  await expect(task).resolves.toBeUndefined();
  expect(port.stop).toHaveBeenCalledOnce();
  response.resolve("# 更新");
  await read;
  expect(port.send).toHaveBeenCalledExactlyOnceWith(request);
});
it.each(["logo.png", "other.md", "../b.md"])(
  "作業ツリーで候補にできない %s は開かない",
  async (path) => {
    const task = requestMarkdownLinks(
      request,
      "session",
      new AbortController().signal,
    );
    await port.receive?.({ data: { kind: "read", path } });
    await expect(task).resolves.toBeUndefined();
    expect(call).not.toHaveBeenCalled();
    expect(port.stop).toHaveBeenCalledOnce();
  },
);
it("未起動で中断したら Worker を開始せず、失敗した Worker を停止する", async () => {
  await expect(
    requestMarkdownLinks(request, "session", AbortSignal.abort()),
  ).resolves.toBeUndefined();
  expect(port.start).not.toHaveBeenCalled();
  const task = requestMarkdownLinks(
    request,
    "session",
    new AbortController().signal,
  );
  port.error?.();
  await expect(task).resolves.toBeUndefined();
  expect(port.stop).toHaveBeenCalledOnce();
});
it("読み取った本文だけを返し、見出しの候補が揃ったら終了する", async () => {
  vi.mocked(call).mockResolvedValueOnce("# 開始");
  const task = requestMarkdownLinks(
    request,
    "session",
    new AbortController().signal,
  );
  await port.receive?.({ data: { kind: "read", path: "b.md" } });
  expect(port.send).toHaveBeenLastCalledWith("# 開始");
  const result = {
    kind: "heading" as const,
    start: 9,
    end: 9,
    prefix: "",
    items: [{ label: "開始", insertText: "開始" }],
  };
  await port.receive?.({ data: { kind: "done", result } });
  await expect(task).resolves.toEqual(result);
  expect(port.stop).toHaveBeenCalledOnce();
});

function completionEditor() {
  const state = {
    version: 1,
    focused: true,
    composing: false,
    count: 1,
    empty: true,
    moved: false,
    disposed: false,
    length: 10,
    cancelled: false,
  };
  const model = {
    uri: { scheme: "file" },
    getLanguageId: () => "markdown",
    getValue: () => request.source,
    getOffsetAt: () => request.offset,
    getPositionAt: (offset: number) => ({ lineNumber: 1, column: offset + 1 }),
    getValueLength: () => state.length,
    getVersionId: () => state.version,
    isDisposed: () => state.disposed,
  } as unknown as editor.ITextModel;
  const position = { lineNumber: 1, column: 10 } as Position;
  const detach = vi.fn();
  const subscribe = () => ({ dispose: vi.fn() });
  register.mockReturnValueOnce({ dispose: detach });
  let action: editor.IActionDescriptor | undefined;
  let cancel = () => {};
  const token: CancellationToken = {
    get isCancellationRequested() {
      return state.cancelled;
    },
    onCancellationRequested(listener) {
      cancel = () => listener(undefined);
      return subscribe();
    },
  };
  const provide = () =>
    register.mock.calls[0][1].provideCompletionItems(
      model,
      position,
      { triggerKind: 0 },
      token,
    );
  let result: ReturnType<typeof provide>;
  const pane = {
    addAction(descriptor: editor.IActionDescriptor) {
      action = descriptor;
      return subscribe();
    },
    getAction: () => ({
      run() {
        result = provide();
      },
    }),
    get inComposition() {
      return state.composing;
    },
    getSelections: () =>
      Array.from({ length: state.count }, () => ({
        isEmpty: () => state.empty,
      })),
    getModel: () => model,
    getPosition: () => ({ equals: () => !state.moved }),
    hasTextFocus: () => state.focused,
    onKeyDown: subscribe,
    onDidChangeModelContent: subscribe,
    onDidChangeCursorPosition: subscribe,
    onDidChangeCursorSelection: subscribe,
    onDidChangeModel: subscribe,
    onDidCompositionStart: subscribe,
    onDidBlurEditorWidget: subscribe,
    trigger: vi.fn(),
    focus: vi.fn(),
  };
  const editorPane = pane as unknown as editor.IStandaloneCodeEditor;
  const dispose = registerMarkdownLinkCompletion(
    editorPane,
    model,
    "session",
    request.path,
    request.files,
  );
  return {
    state,
    dispose,
    detach,
    provide,
    cancel: () => cancel(),
    start() {
      void action?.run(editorPane);
      return result;
    },
  };
}
const reply = (kind: "heading" | "path" = "heading") =>
  port.receive?.({
    data: {
      kind: "done",
      result: {
        kind,
        start: 4,
        end: 8,
        prefix: "b",
        items: [{ label: "Build steps", insertText: "build-steps" }],
      },
    },
  });
it.each(["heading", "path"] as const)(
  "明示的な起動だけで %s の候補と置換範囲を返す",
  async (kind) => {
    const view = completionEditor();
    expect(await view.provide()).toBeUndefined();
    expect(port.start).not.toHaveBeenCalled();
    const task = view.start();
    await reply(kind);
    const result = await task;
    expect(result?.suggestions).toMatchObject([
      {
        range: [5, 9],
        insertText: "build-steps",
        label: kind === "heading" ? "#build-steps" : "Build steps",
      },
    ]);
    result?.dispose?.();
    view.dispose();
    expect(view.detach).toHaveBeenCalledOnce();
  },
);
it.each([
  { version: 2 },
  { focused: false },
  { moved: true },
  { disposed: true },
  { composing: true },
  { count: 2 },
  { empty: false },
])("解析中に編集条件が %o になったら候補を破棄する", async (change) => {
  const view = completionEditor();
  const task = view.start();
  Object.assign(view.state, change);
  await reply();
  expect(await task).toBeUndefined();
  view.dispose();
});
it.each([
  { length: 524289 },
  { composing: true },
  { cancelled: true },
  { count: 2 },
  { empty: false },
])("起動時に %o なら解析しない", async (change) => {
  const view = completionEditor();
  Object.assign(view.state, change);
  expect(await view.start()).toBeUndefined();
  expect(port.start).not.toHaveBeenCalled();
  view.dispose();
});
it.each(["cancel", "dispose"] as const)(
  "解析中に %s で要求を取り消すと子を停止する",
  async (end) => {
    const view = completionEditor();
    const task = view.start();
    view[end]();
    expect(await task).toBeUndefined();
    expect(port.stop).toHaveBeenCalledOnce();
  },
);
