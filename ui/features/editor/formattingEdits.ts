import { editor, Range } from "monaco-editor/editor/editor.api.js";

type Offsets = {
  from: number;
  to: number;
  replacementFrom: number;
  replacementTo: number;
};

export function formattingEdits(
  original: editor.ITextModel,
  modified: editor.ITextModel,
  changes: readonly editor.ILineChange[],
): editor.IIdentifiedSingleEditOperation[] | undefined {
  const before = original.getValue();
  const after = modified.getValue();
  const originalEol = original.getEOL();
  const modifiedEol = modified.getEOL();
  const offsets = changes.flatMap((change) => {
    if (change.charChanges?.length)
      return change.charChanges.map((part) => ({
        from: original.getOffsetAt({
          lineNumber: part.originalStartLineNumber,
          column: part.originalStartColumn,
        }),
        to: original.getOffsetAt({
          lineNumber: part.originalEndLineNumber,
          column: part.originalEndColumn,
        }),
        replacementFrom: modified.getOffsetAt({
          lineNumber: part.modifiedStartLineNumber,
          column: part.modifiedStartColumn,
        }),
        replacementTo: modified.getOffsetAt({
          lineNumber: part.modifiedEndLineNumber,
          column: part.modifiedEndColumn,
        }),
      }));
    const [start, to] = lineOffsets(
      original,
      change.originalStartLineNumber,
      change.originalEndLineNumber,
    );
    const [replacementStart, replacementTo] = lineOffsets(
      modified,
      change.modifiedStartLineNumber,
      change.modifiedEndLineNumber,
    );
    // Include the preceding separator when the empty side is past the last line.
    const removedAtEnd =
      change.modifiedEndLineNumber === 0 &&
      change.modifiedStartLineNumber === modified.getLineCount();
    const insertedAtEnd =
      change.originalEndLineNumber === 0 &&
      change.originalStartLineNumber === original.getLineCount();
    return [
      {
        from:
          removedAtEnd &&
          before.slice(start - originalEol.length, start) === originalEol
            ? start - originalEol.length
            : start,
        to,
        replacementFrom:
          insertedAtEnd &&
          after.slice(
            replacementStart - modifiedEol.length,
            replacementStart,
          ) === modifiedEol
            ? replacementStart - modifiedEol.length
            : replacementStart,
        replacementTo,
      },
    ];
  });
  return verifiedEdits(original, before, after, offsets);
}

function lineOffsets(
  model: editor.ITextModel,
  start: number,
  end: number,
): [number, number] {
  const offsetAtLine = (line: number) =>
    line > model.getLineCount()
      ? model.getValueLength()
      : model.getOffsetAt({ lineNumber: line, column: 1 });
  return end === 0
    ? [offsetAtLine(start + 1), offsetAtLine(start + 1)]
    : [offsetAtLine(start), offsetAtLine(end + 1)];
}

function verifiedEdits(
  model: editor.ITextModel,
  before: string,
  after: string,
  offsets: Offsets[],
) {
  const edits = offsets.map((part) => editorEdit(model, before, after, part));
  const parts: string[] = [];
  let end = 0;
  for (const edit of edits) {
    const from = model.getOffsetAt(edit.range.getStartPosition());
    if (from < end) return undefined;
    parts.push(before.slice(end, from), edit.text);
    end = model.getOffsetAt(edit.range.getEndPosition());
  }
  parts.push(before.slice(end));
  return parts.join("") === after ? edits : undefined;
}

function editorEdit(
  model: editor.ITextModel,
  before: string,
  after: string,
  part: Offsets,
) {
  let { from, to, replacementFrom, replacementTo } = part;
  while (
    from < to &&
    replacementFrom < replacementTo &&
    before[from] === after[replacementFrom]
  ) {
    from++;
    replacementFrom++;
  }
  while (
    to > from &&
    replacementTo > replacementFrom &&
    before[to - 1] === after[replacementTo - 1]
  ) {
    to--;
    replacementTo--;
  }
  if (
    splitsCharacter(before, from) ||
    splitsCharacter(after, replacementFrom)
  ) {
    from--;
    replacementFrom--;
  }
  if (splitsCharacter(before, to) || splitsCharacter(after, replacementTo)) {
    to++;
    replacementTo++;
  }
  return {
    range: Range.fromPositions(
      model.getPositionAt(from),
      model.getPositionAt(to),
    ),
    text: after.slice(replacementFrom, replacementTo),
  };
}

function splitsCharacter(text: string, offset: number) {
  const left = text.charCodeAt(offset - 1);
  const right = text.charCodeAt(offset);
  return (
    (left === 13 && right === 10) ||
    (left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff)
  );
}
