// @vitest-environment jsdom
import type { editor } from "monaco-editor/editor/editor.api.js";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { useStructureTree } from "./useStructureTree.ts";

const { load } = vi.hoisted(() => ({
  load: vi.fn<(uri: string) => Promise<unknown>>(),
}));
vi.mock("monaco-editor/languages/features/typescript/register.js", () => ({
  getTypeScriptWorker: async () => async () => ({ getNavigationTree: load }),
  getJavaScriptWorker: async () => async () => ({ getNavigationTree: load }),
}));

afterEach(() => {
  cleanup();
  load.mockReset();
  vi.useRealTimers();
});

function declarations(name: string) {
  return {
    text: "example",
    kind: "script",
    spans: [{ start: 0, length: 30 }],
    childItems: [
      { text: name, kind: "class", spans: [{ start: 0, length: 30 }] },
    ],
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

function editorStub(language: "typescript" | "javascript") {
  let version = 1;
  const model = {
    uri: { toString: () => "file:///sample.ts" },
    getLanguageId: () => language,
    getVersionId: () => version,
    getValueLength: () => 30,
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
