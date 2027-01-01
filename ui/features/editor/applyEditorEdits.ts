import {
  type editor,
  Range,
  type Selection,
} from "monaco-editor/editor/editor.api.js";

// Monaco 0.58 merges 1,000 or more edits into a single replacement during
// application or undo. That replacement can remove unchanged line bookmarks.
export const MAX_TRACKED_EDITS = 999;

export function applyEditorEdits(
  pane: editor.ICodeEditor,
  model: editor.ITextModel,
  source: string,
  edits: editor.IIdentifiedSingleEditOperation[],
  selections?: Selection[],
) {
  pane.pushUndoStop();
  const { trimAutoWhitespace } = model.getOptions();
  // Monaco can trim whitespace on a line outside the supplied edit ranges.
  model.updateOptions({ trimAutoWhitespace: false });
  let applied: boolean;
  try {
    applied = pane.executeEdits(source, edits, selections);
  } finally {
    model.updateOptions({ trimAutoWhitespace });
    pane.pushUndoStop();
  }
  return applied;
}

export function editsProduceText(
  model: editor.ITextModel,
  edits: readonly editor.IIdentifiedSingleEditOperation[],
  replacement: string,
) {
  const before = model.getValue();
  const parts: string[] = [];
  let end = 0;
  for (const edit of edits) {
    const from = model.getOffsetAt(Range.getStartPosition(edit.range));
    if (from < end) return false;
    parts.push(before.slice(end, from), edit.text ?? "");
    end = model.getOffsetAt(Range.getEndPosition(edit.range));
  }
  parts.push(before.slice(end));
  return parts.join("") === replacement;
}
