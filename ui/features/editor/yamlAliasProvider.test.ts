import { afterEach, expect, it, vi } from "vitest";
import type {
  editor,
  languages,
  CancellationToken,
  Position,
} from "monaco-editor/editor/editor.api.js";
import { registerYamlAliasCompletion } from "./yamlAliasProvider.ts";
import type { YamlAliasCompletion } from "./yamlAliasCompletion.ts";

const register = vi.hoisted(() =>
  vi.fn<
    (
      selector: unknown,
      provider: languages.CompletionItemProvider,
    ) => { dispose(): void }
  >(),
);
vi.mock("monaco-editor/editor/editor.api.js", () => ({
  languages: {
    registerCompletionItemProvider: register,
    CompletionItemKind: { Reference: 1 },
  },
  Range: {
    fromPositions: (start: Position, end: Position) => [
      start.column,
      end.column,
    ],
  },
}));
const port = vi.hoisted(() => ({
  send: vi.fn(),
  stop: vi.fn(),
  receive: undefined as
    | ((event: { data?: YamlAliasCompletion }) => void)
    | undefined,
  error: undefined as (() => void) | undefined,
}));
vi.mock("./yamlAliasCompletion.worker.ts?worker", () => ({
  default: class {
    set onmessage(handler: typeof port.receive) {
      port.receive = handler;
    }
    set onerror(handler: typeof port.error) {
      port.error = handler;
    }
    postMessage = port.send;
    terminate = port.stop;
  },
}));
afterEach(() => vi.resetAllMocks());

function setup() {
  const state = {
    version: 1,
    focused: true,
    empty: true,
    count: 1,
    moved: false,
    disposed: false,
    composing: false,
    length: 19,
    content: "b: *debug",
  };
  const model = {
    uri: { scheme: "file" },
    getLanguageId: () => "yaml",
    getValue: () => "a: &dev 1\nb: *debug",
    getValueLength: () => state.length,
    getLineContent: () => state.content,
    getOffsetAt: () => 16,
    getPositionAt: (offset: number) =>
      offset < 10
        ? { lineNumber: 1, column: offset + 1 }
        : { lineNumber: 2, column: offset - 9 },
    getVersionId: () => state.version,
    isDisposed: () => state.disposed,
  } as unknown as editor.ITextModel;
  const subscribe = () => ({ dispose: vi.fn() });
  const trigger = vi.fn();
  let changeSelection = () => {};
  const pane = {
    getModel: () => model,
    getSelections: () =>
      Array.from({ length: state.count }, () => ({
        isEmpty: () => state.empty,
      })),
    hasTextFocus: () => state.focused,
    get inComposition() {
      return state.composing;
    },
    getPosition: () => ({ equals: () => !state.moved }),
    trigger,
    onDidCompositionStart: subscribe,
    onDidBlurEditorWidget: subscribe,
    onDidChangeModel: subscribe,
    onDidChangeModelContent: subscribe,
    onDidChangeCursorSelection(handler: () => void) {
      changeSelection = handler;
      return subscribe();
    },
  } as unknown as editor.IStandaloneCodeEditor;
  let cancel = () => {};
  const token: CancellationToken = {
    isCancellationRequested: false,
    onCancellationRequested(listener) {
      cancel = () => listener(undefined);
      return subscribe();
    },
  };
  register.mockReturnValueOnce(subscribe());
  const dispose = registerYamlAliasCompletion(pane, model);
  const request = () =>
    register.mock.calls[0][1].provideCompletionItems(
      model,
      { lineNumber: 2, column: 7 } as Position,
      { triggerKind: 0 },
      token,
    );
  function reply() {
    port.receive?.({
      data: { start: 14, end: 19, names: [{ name: "dev", offset: 3 }] },
    });
  }
  return {
    state,
    dispose,
    request,
    reply,
    trigger,
    changeSelection,
    cancel: () => cancel(),
  };
}

it("本文とカーソルを渡し、名前全体を置き換える候補を返す", async () => {
  const { request, reply, dispose, trigger } = setup();
  const task = request();
  expect(port.send).toHaveBeenCalledWith({
    text: "a: &dev 1\nb: *debug",
    cursor: 16,
  });
  reply();
  const result = await task;
  expect(result?.suggestions).toMatchObject([
    { label: "*dev", insertText: "dev", range: [5, 10] },
  ]);
  expect(port.stop).toHaveBeenCalledOnce();
  dispose();
  expect(trigger).toHaveBeenCalledWith(
    "grove.yaml",
    "hideSuggestWidget",
    undefined,
  );
});
it.each([
  { version: 2 },
  { focused: false },
  { empty: false },
  { count: 2 },
  { moved: true },
  { disposed: true },
  { composing: true },
])("要求後に状態が変わったら候補を返さない %j", async (change) => {
  const { request, state, reply } = setup();
  const task = request();
  Object.assign(state, change);
  reply();
  await expect(task).resolves.toBeUndefined();
  expect(port.stop).toHaveBeenCalledOnce();
});
it.each([
  { content: "b: abc" },
  { length: 524289 },
  { composing: true },
  { empty: false },
  { count: 2 },
])("補完対象外なら解析を始めない %j", async (change) => {
  const { request, state } = setup();
  Object.assign(state, change);
  await expect(request()).resolves.toBeUndefined();
  expect(port.send).not.toHaveBeenCalled();
});
it.each(["中止", "切り替え", "解析失敗", "候補なし"])(
  "%s の場合に処理を終え、それ以降の応答を無視する",
  async (reason) => {
    const { request, cancel, dispose, reply } = setup();
    const task = request();
    if (reason === "中止") cancel();
    else if (reason === "切り替え") dispose();
    else if (reason === "解析失敗") port.error?.();
    else port.receive?.({});
    expect(port.stop).toHaveBeenCalledOnce();
    reply();
    await expect(task).resolves.toBeUndefined();
  },
);

it("候補を表示中にカーソルを増やしたら確定前に閉じる", async () => {
  const { request, reply, trigger, state, changeSelection } = setup();
  const task = request();
  reply();
  await task;
  changeSelection();
  expect(trigger).not.toHaveBeenCalled();
  state.count = 2;
  changeSelection();
  expect(trigger).toHaveBeenCalledOnce();
});
it("前の一覧を破棄しても次の要求を中断できる", async () => {
  const { request, reply, dispose } = setup();
  const first = request();
  reply();
  const result = await first;
  const second = request();
  result?.dispose?.();
  dispose();
  expect(port.stop).toHaveBeenCalledTimes(2);
  await expect(second).resolves.toBeUndefined();
});

it("YAML の区切りではない NBSP を含む名前の途中で補完を開始する", async () => {
  const { state, request, reply } = setup();
  state.content = "b: *d\u00a0v";
  const task = request();
  expect(port.send).toHaveBeenCalledOnce();
  reply();
  await task;
});
