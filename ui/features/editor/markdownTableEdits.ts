import { Range, type editor } from "monaco-editor/editor/editor.api.js";
import type { editMarkdownTable } from "./markdownTableDocument.ts";
import type { TableDraft } from "./MarkdownTableGrid.tsx";

// Keep untouched rows as anchors. A moved row can reuse its original line
// if the user moved it back between the same anchors before applying.
function originalRows(rows: TableDraft["sourceRows"]) {
  let previous = -1;
  return rows.map((row, index) => {
    if (!row || row.index <= previous) return null;
    if (
      row.moved &&
      rows
        .slice(index + 1)
        .some((next) => next && !next.moved && next.index < row.index)
    )
      return null;
    previous = row.index;
    return row.index;
  });
}

// A multiline replacement marks even untouched bookmarked lines as deleted.
// Match by the original row, not by text: adjacent rows can be identical.
export function tableEdits(
  model: editor.ITextModel,
  edit: ReturnType<typeof editMarkdownTable>,
  rows: TableDraft["sourceRows"],
) {
  const start = model.getPositionAt(edit.from);
  const end = model.getPositionAt(edit.to);
  if (start.lineNumber === end.lineNumber)
    return [{ range: Range.fromPositions(start, end), text: edit.insert }];
  const sourceRows = originalRows(rows);
  const eol = model.getEOL();
  const after = edit.insert.split(eol);
  const edits: editor.IIdentifiedSingleEditOperation[] = [];
  let previous = start.lineNumber - 1;
  let pending: string[] = [];
  for (const [index, text] of after.entries()) {
    // Header and delimiter stay fixed. Body row 1 is on the third Markdown line.
    const row = index < 2 ? index : sourceRows[index - 1];
    if (row === null) {
      pending.push(text);
      continue;
    }
    const line = start.lineNumber + row + (index >= 2 ? 1 : 0);
    if (pending.length || line !== previous + 1) {
      edits.push({
        range: new Range(previous + 1, 1, line, 1),
        text: pending.length ? pending.join(eol) + eol : "",
      });
      pending = [];
    }
    if (model.getLineContent(line) !== text)
      edits.push({
        range: new Range(line, 1, line, model.getLineMaxColumn(line)),
        text,
      });
    previous = line;
  }
  if (previous < end.lineNumber || pending.length) {
    edits.push({
      range: new Range(
        previous,
        model.getLineMaxColumn(previous),
        end.lineNumber,
        end.column,
      ),
      text: pending.length ? eol + pending.join(eol) : "",
    });
  }
  return edits;
}
