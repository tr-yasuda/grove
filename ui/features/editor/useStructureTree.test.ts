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
}));

afterEach(() => {
  cleanup();
  load.mockReset();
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

  let version = 1;
  const model = {
    uri: { toString: () => "file:///sample.ts" },
    getLanguageId: () => "typescript",
    getVersionId: () => version,
    getValueLength: () => 30,
    getOffsetAt: () => 5,
  };
  let openedModel = model;
  let changedContent = () => {};
  let changedModel = () => {};
  const pane = {
    getModel: () => openedModel,
    getPosition: () => ({ lineNumber: 1, column: 6 }),
    onDidChangeModelContent: (listener: () => void) => {
      changedContent = listener;
      return { dispose() {} };
    },
    onDidChangeModel: (listener: () => void) => {
      changedModel = listener;
      return { dispose() {} };
    },
    onDidChangeCursorPosition: () => ({ dispose() {} }),
  } as unknown as editor.IStandaloneCodeEditor;
  const editorRef = { current: pane };
  const { result } = renderHook(() => useStructureTree(editorRef, 0));
  await waitFor(() => expect(load).toHaveBeenCalledTimes(1));

  act(() => {
    version++;
    changedContent();
  });
  expect(result.current.state.status).toBe("loading");
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  await act(async () => pendingEdit.resolve(declarations("StaleEdit")));
  expect(result.current.state.status).toBe("loading");

  act(() => {
    openedModel = { ...model, getVersionId: () => 2 };
    changedModel();
  });
  await waitFor(() =>
    expect(result.current.state).toMatchObject({
      status: "ready",
      model: openedModel,
      version: 2,
      symbols: [{ name: "Current" }],
    }),
  );
  await act(async () => pendingSwitch.resolve(declarations("StaleSwitch")));
  expect(result.current.state).toMatchObject({
    status: "ready",
    model: openedModel,
    symbols: [{ name: "Current" }],
  });
  expect(result.current.cursorPath.map(({ name }) => name)).toEqual([
    "Current",
  ]);
});
