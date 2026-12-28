// @vitest-environment jsdom
import type { editor } from "monaco-editor/editor/editor.api.js";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { jsxStructure } from "./jsxStructure.ts";
import { MAX_JSX_STRUCTURE_DEPTH } from "./jsxStructureLimits.ts";
import { useStructureTree } from "./useStructureTree.ts";

const { load, loadJsx, workerRegistration } = vi.hoisted(() => ({
  load: vi.fn<(uri: string) => Promise<unknown>>(),
  loadJsx: vi.fn<(uri: string) => Promise<unknown>>(),
  workerRegistration: vi.fn<(language: string) => Promise<void>>(),
}));
vi.mock("monaco-editor/languages/features/typescript/register.js", () => {
  const getWorker = async (language: string) => {
    await workerRegistration(language);
    return async () => ({ getNavigationTree: load, getJsxStructure: loadJsx });
  };
  return {
    getTypeScriptWorker: () => getWorker("typescript"),
    getJavaScriptWorker: () => getWorker("javascript"),
  };
});

beforeEach(() => {
  loadJsx.mockResolvedValue([]);
  workerRegistration.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  load.mockReset();
  loadJsx.mockReset();
  workerRegistration.mockReset();
  vi.useRealTimers();
});

function declarations(name: string, length = 30, kind = "class") {
  return {
    text: "example",
    kind: "script",
    spans: [{ start: 0, length }],
    childItems: [{ text: name, kind, spans: [{ start: 0, length }] }],
  };
}

it("本文の編集と同名パスへの切り替えで古い Worker の結果を破棄する", async () => {
  const pendingEdit = deferred<unknown>();
  const pendingSwitch = deferred<unknown>();
  load
    .mockReturnValueOnce(pendingEdit.promise)
    .mockReturnValueOnce(pendingSwitch.promise)
    .mockResolvedValue(declarations("Current"));

  const current = editorStub("typescript");
  const editorRef = { current: current.pane };
  const { result } = renderHook(() => useStructureTree(editorRef, 0));
  await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  expect(loadJsx).not.toHaveBeenCalled();

  act(() => current.edit());
  expect(result.current.state.status).toBe("loading");
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  await act(async () => pendingEdit.resolve(declarations("StaleEdit")));
  expect(result.current.state.status).toBe("loading");

  act(() => current.replaceModel());
  await waitFor(() =>
    expect(result.current.state).toMatchObject({
      status: "ready",
      model: current.pane.getModel(),
      version: 2,
      symbols: [{ name: "Current" }],
    }),
  );
  await act(async () => pendingSwitch.resolve(declarations("StaleSwitch")));
  expect(result.current.state).toMatchObject({
    status: "ready",
    model: current.pane.getModel(),
    symbols: [{ name: "Current" }],
  });
  expect(result.current.cursorPath.map(({ name }) => name)).toEqual([
    "Current",
  ]);
});

function editorStub(
  language: "typescript" | "javascript",
  path = language === "typescript" ? "sample.ts" : "sample.js",
  textLength = 30,
) {
  let version = 1;
  const model = {
    uri: { toString: () => `file:///${path}` },
    getLanguageId: () => language,
    getVersionId: () => version,
    getValueLength: () => textLength,
    getOffsetAt: ({ column }: { column: number }) => column - 1,
  };
  let openedModel = model;
  let changedContent = () => {};
  let changedModel = () => {};
  let changedCursor = () => {};
  let position = { lineNumber: 1, column: 6 };
  const pane = {
    getModel: () => openedModel,
    getPosition: () => position,
    onDidChangeModelContent: (listener: () => void) => {
      changedContent = listener;
      return { dispose() {} };
    },
    onDidChangeModel: (listener: () => void) => {
      changedModel = listener;
      return { dispose() {} };
    },
    onDidChangeCursorPosition: (listener: () => void) => {
      changedCursor = listener;
      return { dispose() {} };
    },
  } as unknown as editor.IStandaloneCodeEditor;
  return {
    pane,
    edit() {
      version++;
      changedContent();
    },
    replaceModel() {
      openedModel = { ...model, getVersionId: () => 2 };
      changedModel();
    },
    moveTo(column: number) {
      position = { lineNumber: 1, column };
      changedCursor();
    },
  };
}

it("JavaScript の構造取得が時間切れになったら失敗を通知し、再試行の結果を使用する", async () => {
  vi.useFakeTimers();
  const timedOut = deferred<unknown>();
  load
    .mockReturnValueOnce(timedOut.promise)
    .mockResolvedValue(declarations("Invoice"));
  const editorRef = { current: editorStub("javascript").pane };
  const { result, rerender } = renderHook(
    (retry: number) => useStructureTree(editorRef, retry),
    {
      initialProps: 0,
    },
  );
  expect(result.current.state.status).toBe("loading");

  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(result.current.state.status).toBe("failed");
  expect(result.current.cursorPath).toEqual([]);

  rerender(1);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(result.current.cursorPath.map(({ name }) => name)).toEqual([
    "Invoice",
  ]);

  await act(() => timedOut.resolve(declarations("Late")));
  expect(result.current.state).toMatchObject({
    status: "ready",
    symbols: [{ name: "Invoice" }],
  });
});

it("JavaScript の解析に失敗したあと、再試行で宣言とカーソル位置の対応を取得できる", async () => {
  load.mockRejectedValueOnce(Error("worker failed")).mockResolvedValue({
    text: "invoice",
    kind: "script",
    spans: [{ start: 0, length: 30 }],
    childItems: [
      { text: "Bill", kind: "class", spans: [{ start: 0, length: 14 }] },
      { text: "sum", kind: "function", spans: [{ start: 18, length: 12 }] },
    ],
  });
  const current = editorStub("javascript");
  const editorRef = { current: current.pane };
  const { result, rerender } = renderHook(
    (retry: number) => useStructureTree(editorRef, retry),
    {
      initialProps: 0,
    },
  );

  await waitFor(() => expect(result.current.state.status).toBe("failed"));
  rerender(1);
  await waitFor(() =>
    expect(result.current.cursorPath.map(({ name }) => name)).toEqual(["Bill"]),
  );
  act(() => current.moveTo(20));
  expect(result.current.cursorPath.map(({ name }) => name)).toEqual(["sum"]);
  act(() => current.moveTo(16));
  expect(result.current.cursorPath).toEqual([]);
});

it("TSX の編集より前のタグが遅れて届いても現在の JSX と移動位置を保つ", async () => {
  const original = "function View() { return <Before />; }";
  const edited = "function View() { return <AfterX />; }";
  const staleJsx = deferred<unknown>();
  load.mockResolvedValue(declarations("View", edited.length, "function"));
  loadJsx
    .mockReturnValueOnce(staleJsx.promise)
    .mockResolvedValue(jsxStructure("View.tsx", edited));
  const current = editorStub("typescript", "View.tsx", edited.length);
  const editorRef = { current: current.pane };
  const { result } = renderHook(() => useStructureTree(editorRef, 0));
  await waitFor(() => expect(loadJsx).toHaveBeenCalledWith("file:///View.tsx"));

  act(() => current.edit());
  await waitFor(() =>
    expect(result.current.state).toMatchObject({
      status: "ready",
      version: 2,
      symbols: [{ name: "View", children: [{ name: "<AfterX>" }] }],
    }),
  );
  await act(async () => staleJsx.resolve(jsxStructure("View.tsx", original)));
  act(() => current.moveTo(edited.indexOf("AfterX") + 1));
  expect(result.current.cursorPath.map(({ name }) => name)).toEqual([
    "View",
    "<AfterX>",
  ]);
});

it.each([
  ["Worker", MAX_JSX_STRUCTURE_DEPTH + 1],
  ["宣言との統合", MAX_JSX_STRUCTURE_DEPTH],
] as const)(
  "%s で JSX の深さ上限を超えても通常の宣言に移動できる",
  async (_stage, depth) => {
    const prefix = "function View() { return ";
    const text =
      prefix + "<Tag>".repeat(depth) + "</Tag>".repeat(depth) + "; }";
    load.mockResolvedValue(declarations("View", text.length, "function"));
    loadJsx.mockResolvedValue(jsxStructure("View.tsx", text));
    const current = editorStub("typescript", "View.tsx", text.length);
    const editorRef = { current: current.pane };
    const { result } = renderHook(() => useStructureTree(editorRef, 0));
    await waitFor(() =>
      expect(result.current.state).toMatchObject({
        status: "ready",
        jsxLimited: true,
        symbols: [{ name: "View", children: [] }],
      }),
    );
    expect(result.current.cursorPath.map(({ name }) => name)).toEqual(["View"]);
  },
);

it.each([
  ["typescript", "TypeScript", "Wallet.tsx"],
  ["javascript", "JavaScript", "Wallet.jsx"],
] as const)(
  "%s の初回表示で言語サービスが起動中なら登録を待って JSX を表示する",
  async (language, workerName, path) => {
    const source = "function Wallet() { return <strong />; }";
    workerRegistration.mockRejectedValueOnce(`${workerName} not registered!`);
    load.mockResolvedValue(declarations("Wallet", source.length, "function"));
    loadJsx.mockResolvedValue(jsxStructure(path, source));
    const openedEditor = editorStub(language, path, source.length);
    const editorRef = { current: openedEditor.pane };
    const { result } = renderHook(() => useStructureTree(editorRef, 0));

    await waitFor(() =>
      expect(result.current.state).toMatchObject({
        status: "ready",
        symbols: [{ name: "Wallet", children: [{ name: "<strong>" }] }],
      }),
    );
    expect(workerRegistration.mock.calls).toEqual([[language], [language]]);
  },
);

it("言語サービスが登録されない場合は待ち時間の上限で停止する", async () => {
  vi.useFakeTimers();
  workerRegistration.mockRejectedValue("TypeScript not registered!");
  const openedEditor = editorStub("typescript", "Wallet.tsx");
  const editorRef = { current: openedEditor.pane };
  const { result } = renderHook(() => useStructureTree(editorRef, 0));

  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(result.current.state.status).toBe("failed");
  const attempts = workerRegistration.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(workerRegistration).toHaveBeenCalledTimes(attempts);
  expect(load).not.toHaveBeenCalled();
});
