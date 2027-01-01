import type { editor } from "monaco-editor/editor/editor.api.js";

export type DiffStatus = "pending" | "ready" | "incomplete";
export function diffStatus(diff: editor.IStandaloneDiffEditor): DiffStatus {
  if (diff.getLineChanges() === null) return "pending";
  // Monaco 0.58 exposes partial mappings through getLineChanges even after a timeout.
  if (
    !("getDiffComputationResult" in diff) ||
    typeof diff.getDiffComputationResult !== "function"
  )
    return "incomplete";
  const result: unknown = diff.getDiffComputationResult();
  return result &&
    typeof result === "object" &&
    "quitEarly" in result &&
    result.quitEarly === false
    ? "ready"
    : "incomplete";
}
