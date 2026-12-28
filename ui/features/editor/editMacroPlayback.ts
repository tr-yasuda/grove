import {
  editor,
  Position,
  Range,
  Selection,
  type IPosition,
} from "monaco-editor/editor/editor.api.js";
import { applyEditorEdits, editsProduceText } from "./applyEditorEdits.ts";

export type MacroPosition = { lineDelta: number; column: number };
export type MacroChange = {
  start: MacroPosition;
  end: MacroPosition;
  text: string;
};
export type MacroStep = MacroChange[];

function relativePosition(
  anchor: IPosition,
  lineNumber: number,
  column: number,
): MacroPosition {
  const lineDelta = lineNumber - anchor.lineNumber;
  return {
    lineDelta,
    column: lineDelta === 0 ? column - anchor.column : column,
  };
}

function atPosition(anchor: IPosition, position: MacroPosition) {
  return new Position(
    anchor.lineNumber + position.lineDelta,
    position.lineDelta === 0
      ? anchor.column + position.column
      : position.column,
  );
}

function positionAfterText(start: IPosition, text: string) {
  const lines = text.split(/\r\n?|\n/u);
  return new Position(
    start.lineNumber + lines.length - 1,
    lines.length === 1 ? start.column + text.length : lines.at(-1)!.length + 1,
  );
}

export function captureMacroStep(
  anchor: IPosition,
  changes: readonly Pick<editor.IModelContentChange, "range" | "text">[],
) {
  // Monaco reports the edits in document order from the end to the start.
  const first = changes[changes.length - 1]!;
  return {
    step: changes.map(({ range, text }) => ({
      start: relativePosition(anchor, range.startLineNumber, range.startColumn),
      end: relativePosition(anchor, range.endLineNumber, range.endColumn),
      text: text.replace(/\r\n?/gu, "\n"),
    })),
    anchor: positionAfterText(
      new Position(first.range.startLineNumber, first.range.startColumn),
      first.text,
    ),
  };
}

type TextPiece = { start: number; end: number } | { text: string };

function splitAt(pieces: TextPiece[], offset: number) {
  let remaining = offset;
  for (const [index, piece] of pieces.entries()) {
    if (remaining === 0) return index;
    const length =
      "text" in piece ? piece.text.length : piece.end - piece.start;
    if (remaining < length) {
      if ("text" in piece) {
        pieces.splice(
          index,
          1,
          { text: piece.text.slice(0, remaining) },
          { text: piece.text.slice(remaining) },
        );
      } else {
        const split = piece.start + remaining;
        pieces.splice(
          index,
          1,
          { start: piece.start, end: split },
          { start: split, end: piece.end },
        );
      }
      return index + 1;
    }
    remaining -= length;
  }
  return pieces.length;
}

function toOriginalEdits(
  model: editor.ITextModel,
  pieces: TextPiece[],
  originalLength: number,
) {
  const edits: editor.IIdentifiedSingleEditOperation[] = [];
  let originalOffset = 0;
  let inserted = "";
  for (const piece of [
    ...pieces,
    { start: originalLength, end: originalLength },
  ]) {
    if ("text" in piece) {
      inserted += piece.text;
      continue;
    }
    if (piece.start !== originalOffset || inserted) {
      edits.push({
        range: Range.fromPositions(
          model.getPositionAt(originalOffset),
          model.getPositionAt(piece.start),
        ),
        text: inserted,
      });
    }
    originalOffset = piece.end;
    inserted = "";
  }
  return edits;
}

export function playMacro(
  pane: editor.ICodeEditor,
  steps: readonly MacroStep[],
) {
  const model = pane.getModel();
  let anchor = pane.getPosition();
  if (!model || !anchor || pane.getOption(editor.EditorOption.readOnly))
    return false;

  const original = model.getValue();
  const pieces: TextPiece[] = [{ start: 0, end: original.length }];
  const simulation = editor.createModel("", "plaintext");
  try {
    simulation.setEOL(
      model.getEOL() === "\r\n"
        ? editor.EndOfLineSequence.CRLF
        : editor.EndOfLineSequence.LF,
    );
    simulation.applyEdits([{ range: new Range(1, 1, 1, 1), text: original }]);
    for (const step of steps) {
      const edits: editor.IIdentifiedSingleEditOperation[] = [];
      let previousStart: Position | undefined;
      let nextAnchor: Position = anchor;
      for (const change of step) {
        const start = atPosition(anchor, change.start);
        const end = atPosition(anchor, change.end);
        if (
          !start.equals(simulation.validatePosition(start)) ||
          !end.equals(simulation.validatePosition(end)) ||
          end.isBefore(start) ||
          previousStart?.isBefore(end)
        )
          return false;
        const text = change.text.replace(/\n/gu, simulation.getEOL());
        const startIndex = splitAt(pieces, simulation.getOffsetAt(start));
        const endIndex = splitAt(pieces, simulation.getOffsetAt(end));
        pieces.splice(
          startIndex,
          endIndex - startIndex,
          ...(text ? [{ text }] : []),
        );
        edits.push({ range: Range.fromPositions(start, end), text });
        previousStart = start;
        nextAnchor = positionAfterText(start, text);
      }
      // Monaco orders equal ranges by their input order. Model change events
      // have the reverse order so they can be applied one at a time.
      simulation.applyEdits(edits.reverse());
      anchor = nextAnchor;
    }

    if (
      pane.getModel() !== model ||
      pane.getOption(editor.EditorOption.readOnly)
    )
      return false;
    const plannedText = simulation.getValue();
    if (plannedText === original) {
      pane.setPosition(anchor);
      pane.revealPositionInCenterIfOutsideViewport(anchor);
      pane.focus();
      return true;
    }
    // Keep untouched ranges intact for bookmarks and other Monaco decorations.
    const edits = toOriginalEdits(model, pieces, original.length);
    if (!editsProduceText(model, edits, plannedText)) return false;
    const applied = applyEditorEdits(pane, model, "grove.editMacro", edits, [
      Selection.fromPositions(anchor),
    ]);
    if (applied) {
      pane.revealPositionInCenterIfOutsideViewport(anchor);
      pane.focus();
    }
    return applied;
  } finally {
    simulation.dispose();
  }
}
