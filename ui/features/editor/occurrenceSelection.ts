import {
  editor,
  KeyCode,
  KeyMod,
  Range,
  Selection,
  SelectionDirection,
} from "monaco-editor/editor/editor.api.js";
import "monaco-editor/editor/contrib/multicursor/browser/multicursor.js";
import { tr } from "../../shared/ja.ts";

export const nextOccurrence = "grove.file.selectNextOccurrence";
export const allOccurrences = "grove.file.selectAllOccurrences";

function selectOccurrence(pane: editor.ICodeEditor, mode: "next" | "all") {
  const model = pane.getModel();
  const selections = pane.getSelections();
  const primary = selections?.[0];
  if (!model || !selections || !primary) return;

  const word = model.getWordAtPosition(primary.getStartPosition());
  const wordRange =
    word &&
    new Range(
      primary.startLineNumber,
      word.startColumn,
      primary.startLineNumber,
      word.endColumn,
    );
  const wholeWord =
    wordRange && (primary.isEmpty() || wordRange.equalsRange(primary));
  const separators = wholeWord
    ? pane.getOption(editor.EditorOption.wordSeparators)
    : null;
  const searchRange = primary.isEmpty() ? wordRange : primary;
  if (!searchRange) return;
  const text = model.getValueInRange(
    searchRange,
    editor.EndOfLinePreference.LF,
  );
  if (!text) return;

  const limit = pane.getOption(editor.EditorOption.multiCursorLimit);
  if (mode === "next") {
    if (primary.isEmpty()) {
      pane.setSelections([
        Selection.fromRange(searchRange, SelectionDirection.LTR),
        ...selections.slice(1),
      ]);
      return;
    }
    if (selections.length >= limit) return;
    const last = selections[selections.length - 1];
    const next = model.findNextMatch(
      text,
      last.getEndPosition(),
      false,
      true,
      separators,
      false,
    );
    if (
      !next ||
      selections.some((selected) => Range.areIntersecting(selected, next.range))
    )
      return;
    pane.setSelections([
      ...selections,
      Selection.fromRange(next.range, SelectionDirection.LTR),
    ]);
    pane.revealRangeInCenterIfOutsideViewport(next.range);
    return;
  }

  // Search either side of the exact source selection so a non-overlapping
  // search from the start cannot replace it with an earlier overlapping match.
  const document = model.getFullModelRange();
  const matchesBefore = model.findMatches(
    text,
    Range.fromPositions(
      document.getStartPosition(),
      searchRange.getStartPosition(),
    ),
    false,
    true,
    separators,
    false,
    limit,
  );
  const matchesAfter =
    matchesBefore.length < limit
      ? model.findMatches(
          text,
          Range.fromPositions(
            searchRange.getEndPosition(),
            document.getEndPosition(),
          ),
          false,
          true,
          separators,
          false,
          limit - matchesBefore.length,
        )
      : [];
  // Monaco 0.58 can return a literal match that starts inside the search
  // range and ends outside it, crossing the primary selection.
  const matches = [...matchesBefore, ...matchesAfter]
    .filter(({ range }) => !Range.areIntersecting(range, searchRange))
    .slice(0, limit - 1);
  pane.setSelections([
    primary.isEmpty()
      ? Selection.fromRange(searchRange, SelectionDirection.LTR)
      : primary,
    ...matches.map(({ range }) =>
      Selection.fromRange(range, SelectionDirection.LTR),
    ),
  ]);
}

const occurrenceActions: editor.IActionDescriptor[] = [
  {
    id: nextOccurrence,
    label: tr("次の一致を追加", "Add next match"),
    precondition: "!editorReadonly",
    keybindingContext: "editorTextFocus",
    keybindings: [KeyMod.CtrlCmd | KeyCode.KeyD],
    run: (pane) => selectOccurrence(pane, "next"),
  },
  {
    id: allOccurrences,
    label: tr("すべての一致を選択", "Select all matches"),
    precondition: "!editorReadonly",
    keybindingContext: "editorTextFocus",
    keybindings: [
      KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyL,
      KeyMod.CtrlCmd | KeyCode.F2,
    ],
    run: (pane) => selectOccurrence(pane, "all"),
  },
];

export function registerOccurrenceActions(pane: editor.IStandaloneCodeEditor) {
  const subscriptions = occurrenceActions.map((action) =>
    pane.addAction(action),
  );
  return () => subscriptions.forEach((subscription) => subscription.dispose());
}
