import type { editor } from "monaco-editor/editor/editor.api.js";
export type Side = "old" | "new";
export type Anchor = { side: Side; start: number; end: number; code: string };
export type AddComment = (
  side: Side,
  start: number,
  end: number,
  code: string,
  text: string,
) => Promise<void>;
export function anchor(
  pane: editor.ICodeEditor,
  side: Side,
): Anchor | undefined {
  const model = pane.getModel();
  const sel = pane.getSelection();
  if (!model || !sel || !model.getValueLength()) return;
  const start = sel.startLineNumber;
  // Selecting to column 1 excludes that last line.
  const end =
    sel.endColumn === 1 && sel.endLineNumber > start
      ? sel.endLineNumber - 1
      : sel.endLineNumber;
  const code = model.getValueInRange({
    startLineNumber: start,
    startColumn: 1,
    endLineNumber: end,
    endColumn: model.getLineMaxColumn(end),
  });
  return { start, end, side, code };
}
