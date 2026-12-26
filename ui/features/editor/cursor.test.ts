// @vitest-environment jsdom

import type { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, expect, it, vi } from "vitest";
import { trackCursor } from "./cursor.ts";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

it("カーソル位置の保存容量が足りない場合にファイル履歴を解放し、位置を復元できる", () => {
  const cursorKey = "grove.editor.positions";
  const recent = "grove.recentFiles";
  localStorage.setItem(recent, "[]");
  const original = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key,
    value,
  ) {
    if (key === cursorKey && this.getItem(recent) !== null)
      throw new DOMException("full", "QuotaExceededError");
    original.call(this, key, value);
  });
  const position = { lineNumber: 4, column: 6 };
  const onDidChangeCursorPosition = vi.fn<
    (listener: () => void) => { dispose: () => void }
  >(() => ({ dispose: vi.fn() }));
  const setPosition = vi.fn();
  const pane = {
    getPosition: () => position,
    onDidChangeCursorPosition,
    revealPositionInCenterIfOutsideViewport: vi.fn(),
    setPosition,
  } as unknown as editor.IStandaloneCodeEditor;

  const active = trackCursor(pane, "session/file.ts");
  onDidChangeCursorPosition.mock.calls[0][0]();
  active.dispose();

  expect(localStorage.getItem(recent)).toBeNull();
  expect(localStorage.getItem(cursorKey)).toBe(
    JSON.stringify([{ key: "session/file.ts", ...position }]),
  );
  trackCursor(pane, "session/file.ts").dispose();
  expect(setPosition).toHaveBeenCalledWith(expect.objectContaining(position));
});
