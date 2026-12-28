import {
  Range,
  type editor,
  type IPosition,
} from "monaco-editor/editor/editor.api.js";
import { captureMacroStep, type MacroStep } from "./editMacroPlayback.ts";
import { isMacroInput } from "./editMacroInput.ts";
import { withinMacroLimit } from "./editMacroStorage.ts";

export type MacroRecording = {
  readonly pane: editor.IStandaloneCodeEditor;
  readonly model: editor.ITextModel;
  anchor: IPosition;
  readonly steps: MacroStep[];
};

export type DiscardedRecording = "unsupported-edit" | "limit";

export function observeMacroRecording(
  recording: MacroRecording,
  discarded: (reason: DiscardedRecording) => void,
) {
  const { pane, model } = recording;
  let composition: { from: number; end: number } | undefined;
  let stopped = false;

  function discard(reason: DiscardedRecording) {
    stopped = true;
    recording.steps.length = 0;
    discarded(reason);
  }

  function record(
    changes: readonly Pick<editor.IModelContentChange, "range" | "text">[],
  ) {
    const captured = captureMacroStep(recording.anchor, changes);
    recording.anchor = captured.anchor;
    recording.steps.push(captured.step);
    if (!withinMacroLimit(recording.steps)) discard("limit");
  }

  const subscriptions = [
    model.onDidChangeContent((event) => {
      if (stopped || !event.changes.length) return;
      if (
        event.isUndoing ||
        event.isRedoing ||
        event.isFlush ||
        event.isEolChange ||
        !pane.hasTextFocus() ||
        !isMacroInput(event, composition !== undefined)
      ) {
        discard("unsupported-edit");
        return;
      }
      if (composition) {
        for (const change of event.changes) {
          if (
            change.rangeOffset < composition.from ||
            change.rangeOffset + change.rangeLength > composition.end
          ) {
            discard("unsupported-edit");
            return;
          }
          composition.end += change.text.length - change.rangeLength;
        }
      } else {
        record(event.changes);
      }
    }),
    pane.onDidCompositionStart(() => {
      if (stopped) return;
      const selections = pane.getSelections();
      if (selections?.length !== 1 || !selections[0]?.isEmpty()) {
        discard("unsupported-edit");
        return;
      }
      const offset = model.getOffsetAt(selections[0].getPosition());
      composition = { from: offset, end: offset };
    }),
    pane.onDidCompositionEnd(() => {
      if (stopped || !composition) return;
      const { from, end } = composition;
      composition = undefined;
      if (from === end) return;
      const start = model.getPositionAt(from);
      const text = model.getValueInRange(
        Range.fromPositions(start, model.getPositionAt(end)),
      );
      record([{ range: Range.fromPositions(start), text }]);
    }),
    pane.onDidChangeModel(() => {
      if (!stopped) discard("unsupported-edit");
    }),
  ];
  return () => {
    for (const subscription of subscriptions) subscription.dispose();
  };
}
