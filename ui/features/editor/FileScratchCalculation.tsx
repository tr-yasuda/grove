import { editor, type Selection } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { tr } from "../../shared/ja.ts";
import {
  calculationLabel,
  ScratchCalculation,
} from "../scratch/ScratchCalculation.tsx";
import { applyEditorEdits } from "./applyEditorEdits.ts";
import { editorAction, editorError } from "./editorStyles.ts";

// Workspace saves in src/modules/git/files.ts validate the complete UTF-8 file.
const MAX_EDITOR_FILE_BYTES = 8 * 1024 * 1024;
const snippetFieldAction = "grove.scratchCalculation.snippetField";

type Target = {
  pane: editor.IStandaloneCodeEditor;
  model: editor.ITextModel;
  version: number;
  selections: Selection[];
  snippetField: boolean;
  selectedText: string;
  diskText: string;
  invalidated: boolean;
  maxReplacementCodeUnits: number;
};

export function FileScratchCalculation({
  path,
  editorRef,
  disabled,
  diskText,
}: {
  path: string;
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>;
  disabled: boolean;
  diskText: string;
}) {
  const [target, setTarget] = useState<Target>();
  const [error, setError] = useState("");
  const [changed, setChanged] = useState(false);
  const latest = useRef({ disabled, diskText });
  const closedTarget = useRef<Target>(undefined);

  useLayoutEffect(() => {
    const closed = closedTarget.current;
    if (target || !closed) return;
    closedTarget.current = undefined;
    // Until the dialog's cleanup runs, the browser blocks focus outside it.
    if (
      editorRef.current === closed.pane &&
      closed.pane.getModel() === closed.model
    )
      closed.pane.focus();
  }, [editorRef, target]);

  const isCurrent = useCallback(
    (snapshot: Target) => {
      const {
        pane,
        model,
        version,
        selections: original,
        snippetField,
      } = snapshot;
      const selections = pane.getSelections();
      return (
        !snapshot.invalidated &&
        !latest.current.disabled &&
        latest.current.diskText === snapshot.diskText &&
        editorRef.current === pane &&
        pane.getModel() === model &&
        !pane.inComposition &&
        !pane.getOption(editor.EditorOption.readOnly) &&
        model.getVersionId() === version &&
        (!snippetField ||
          pane.getAction(snippetFieldAction)?.isSupported() === true) &&
        selections?.length === original.length &&
        original.every((selection, index) =>
          selection.equalsSelection(selections[index]),
        )
      );
    },
    [editorRef],
  );

  useLayoutEffect(() => {
    latest.current = { disabled, diskText };
    if (target && !isCurrent(target)) invalidate(target);
  }, [disabled, diskText, target, isCurrent]);

  const openSnippetField = useEffectEvent(() => open(true));

  useEffect(() => {
    const action = editorRef.current?.addAction({
      id: snippetFieldAction,
      label: tr(
        "入力欄をスクラッチで計算",
        "Calculate snippet field with scratch",
      ),
      precondition: "inSnippetMode && hasNextTabstop && !editorReadonly",
      run: () => openSnippetField(),
    });
    return () => action?.dispose();
  }, [editorRef]);

  useLayoutEffect(() => {
    if (!target) return;
    const check = () => {
      if (!isCurrent(target)) invalidate(target);
    };
    const watchers = [
      target.pane.onDidChangeModel(check),
      target.pane.onDidChangeCursorSelection(check),
      target.model.onDidChangeContent(check),
      target.pane.onDidCompositionStart(() => invalidate(target)),
    ];
    check();
    return () => {
      for (const watcher of watchers) watcher.dispose();
    };
  }, [target, isCurrent]);

  function invalidate(snapshot: Target) {
    snapshot.invalidated = true;
    setChanged(true);
  }

  function open(snippetField: boolean) {
    if (target || disabled) return;
    setError("");
    const pane = editorRef.current;
    const model = pane?.getModel();
    const selections = pane?.getSelections();
    if (
      !pane ||
      !model ||
      pane.inComposition ||
      pane.getOption(editor.EditorOption.readOnly)
    )
      return;
    if (
      !selections?.length ||
      (!snippetField && (selections.length !== 1 || selections[0].isEmpty()))
    ) {
      setError(
        tr("テキストを1か所選択してください。", "Select one range of text."),
      );
      return;
    }
    const selectedText = model.getValueInRange(selections[0]);
    if (
      selections.some(
        (selection) => model.getValueInRange(selection) !== selectedText,
      )
    ) {
      setError(
        tr(
          "連動する入力欄の値が異なります。同じ値にしてから計算してください。",
          "The linked fields have different values. Give them the same value before calculating.",
        ),
      );
      return;
    }
    const snapshot = {
      pane,
      model,
      version: model.getVersionId(),
      selections,
      snippetField,
      selectedText,
      diskText,
      invalidated: false,
      maxReplacementCodeUnits: Math.floor(
        (MAX_EDITOR_FILE_BYTES -
          model.getValueLength(undefined, true) +
          selectedText.length * selections.length) /
          selections.length,
      ),
    };
    setTarget(snapshot);
    setChanged(false);
  }

  function close() {
    closedTarget.current = target;
    setTarget(undefined);
  }

  return (
    <>
      <button
        type="button"
        className={editorAction}
        disabled={disabled || !!target}
        aria-haspopup="dialog"
        onClick={() => {
          const action = editorRef.current?.getAction(snippetFieldAction);
          if (action?.isSupported()) void action.run();
          else open(false);
        }}
      >
        {calculationLabel}
      </button>
      {error && (
        <span role="alert" className={editorError}>
          {error}
        </span>
      )}
      {target && (
        <ScratchCalculation
          target={{
            label: target.snippetField
              ? tr(
                  `${path} · 定型コードの入力欄 ${target.selections.length} か所`,
                  target.selections.length === 1
                    ? `${path} · 1 snippet field location`
                    : `${path} · ${target.selections.length} snippet field locations`,
                )
              : `${path} · ${target.selections[0].startLineNumber}:${target.selections[0].startColumn}–${target.selections[0].endLineNumber}:${target.selections[0].endColumn}`,
            value: target.selectedText.replace(/\r\n?/g, "\n"),
            changed,
            isCurrent: () => isCurrent(target),
            resultStatus: (result) => scratchReplacementStatus(target, result),
            apply: (result) => {
              const text = editorLineEndings(target.model, result);
              return applyEditorEdits(
                target.pane,
                target.model,
                "grove.scratchCalculation",
                target.selections.map((range) => ({ range, text })),
              );
            },
          }}
          close={close}
        />
      )}
    </>
  );
}

function editorLineEndings(model: editor.ITextModel, text: string) {
  return text.replace(/\r\n?|\n/g, model.getEOL());
}

function scratchReplacementStatus(target: Target, result: string) {
  const { model, selectedText, selections, maxReplacementCodeUnits } = target;
  const replacement = editorLineEndings(model, result);
  if (replacement === selectedText) return "unchanged";
  if (replacement.length > maxReplacementCodeUnits) return "tooLarge";

  const original = model.getValue(undefined, true);
  const bomLength = original.length - model.getValueLength();
  const ranges = selections
    .map((range) => ({
      start: bomLength + model.getOffsetAt(range.getStartPosition()),
      end: bomLength + model.getOffsetAt(range.getEndPosition()),
    }))
    .sort((left, right) => left.start - right.start);
  const pieces: string[] = [];
  let offset = 0;
  for (const { start, end } of ranges) {
    pieces.push(original.slice(offset, start), replacement);
    offset = end;
  }
  pieces.push(original.slice(offset));
  const next = pieces.join("");
  if (next.includes("\0")) return "invalidText";
  const utf8 = new TextEncoder().encode(next);
  if (utf8.length > MAX_EDITOR_FILE_BYTES) return "tooLarge";
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(utf8) === next
    ? "ready"
    : "invalidText";
}
