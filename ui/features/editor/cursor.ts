import type { editor } from "monaco-editor/editor/editor.api.js";
import { storeWithRecentFilesEviction } from "../../shared/reviewStorage.ts";

const POSITION_KEY = "grove.editor.positions";
const MAX_RECENT_FILES = 100;
const IDLE_SAVE_MS = 350;

type Position = { key: string; lineNumber: number; column: number };
function recentPositions(): Position[] {
  try {
    const saved: unknown = JSON.parse(
      localStorage.getItem(POSITION_KEY) ?? "[]",
    );
    if (!Array.isArray(saved)) return [];
    return saved
      .slice(0, MAX_RECENT_FILES)
      .filter(
        (position) =>
          position &&
          typeof position.key === "string" &&
          Number.isSafeInteger(position.lineNumber) &&
          position.lineNumber > 0 &&
          Number.isSafeInteger(position.column) &&
          position.column > 0,
      );
  } catch {
    return [];
  }
}

// Only store coordinates. A restored selection must never replace text on the
// first keystroke. Monaco clamps the saved position if the file has shrunk.
export function trackCursor(pane: editor.IStandaloneCodeEditor, key: string) {
  const previous = recentPositions().find((position) => position.key === key);
  function restore() {
    if (!previous) return;
    pane.setPosition(previous);
    pane.revealPositionInCenterIfOutsideViewport(previous);
  }
  restore();
  let pending: ReturnType<typeof setTimeout> | undefined;
  function flush() {
    if (pending === undefined) return;
    clearTimeout(pending);
    pending = undefined;
    const position = pane.getPosition();
    if (!position) return;
    try {
      const recent = recentPositions().filter((entry) => entry.key !== key);
      recent.unshift({
        key,
        lineNumber: position.lineNumber,
        column: position.column,
      });
      storeWithRecentFilesEviction(
        POSITION_KEY,
        JSON.stringify(recent.slice(0, MAX_RECENT_FILES)),
      );
    } catch {
      // Storage pressure must not prevent saving edits or disposing the editor.
    }
  }
  const subscription = pane.onDidChangeCursorPosition(() => {
    clearTimeout(pending);
    pending = setTimeout(flush, IDLE_SAVE_MS);
  });
  window.addEventListener("pagehide", flush);
  return {
    restore,
    dispose() {
      flush();
      window.removeEventListener("pagehide", flush);
      subscription.dispose();
    },
  };
}
