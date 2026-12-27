import {
  editor,
  KeyCode,
  KeyMod,
  Selection,
} from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import type { SpringConfiguration } from "../../../src/modules/editor/springMetadata.ts";
import { call } from "../../shared/bridge.ts";
import { editorAction } from "./editorStyles.ts";
import {
  SpringPropertiesDialog,
  springSuggestionsLabel,
  type SpringFeedback,
} from "./SpringPropertiesDialog.tsx";
import {
  springPropertyContext,
  type SpringPropertyContext,
} from "./springPropertiesText.ts";

type CompletionTarget = {
  pane: editor.IStandaloneCodeEditor;
  model: editor.ITextModel;
  version: number;
  selection: Selection;
  context: SpringPropertyContext;
  checking: boolean;
};

type CompletionView = {
  context?: SpringPropertyContext;
  configuration?: SpringConfiguration;
  feedback?: SpringFeedback;
};

function matchesEditor(
  target: CompletionTarget,
  currentEditor: editor.IStandaloneCodeEditor | null,
) {
  const { pane, model, version, selection } = target;
  if (pane !== currentEditor || model.isDisposed()) return false;
  const current = pane.getSelections();
  return (
    pane.getModel() === model &&
    model.getVersionId() === version &&
    !pane.getOption(editor.EditorOption.readOnly) &&
    !pane.inComposition &&
    current?.length === 1 &&
    selection.equalsSelection(current[0])
  );
}

function readConfiguration(session: string, path: string) {
  return call("readSpringConfiguration", session, path).catch(
    (): SpringConfiguration => ({ kind: "unavailable" }),
  );
}

export function SpringProperties({
  session,
  path,
  editorRef,
}: {
  session: string;
  path: string;
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>;
}) {
  const active = useRef<CompletionTarget>(undefined);
  const [view, setView] = useState<CompletionView>();
  const title = springSuggestionsLabel();

  function close() {
    active.current = undefined;
    setView(undefined);
  }

  const open = useCallback(async () => {
    const pane = editorRef.current;
    const model = pane?.getModel();
    if (
      !pane ||
      !model ||
      pane.inComposition ||
      pane.getOption(editor.EditorOption.readOnly)
    )
      return;
    const selections = pane.getSelections();
    const selection = selections?.length === 1 ? selections[0] : undefined;
    const context = selection?.isEmpty()
      ? springPropertyContext(
          (line) => model.getLineContent(line),
          selection.positionLineNumber,
          selection.positionColumn,
        )
      : undefined;
    if (!context || !selection) {
      active.current = undefined;
      setView({ feedback: "cursor" });
      return;
    }

    const target = {
      pane,
      model,
      selection,
      context,
      version: model.getVersionId(),
      checking: false,
    };
    active.current = target;
    setView({ context });
    const configuration = await readConfiguration(session, path);
    if (active.current !== target) return;
    setView(
      matchesEditor(target, editorRef.current)
        ? { context, configuration }
        : { feedback: "changed" },
    );
  }, [editorRef, path, session]);

  useLayoutEffect(() => {
    const action = editorRef.current?.addAction({
      id: "grove.file.springSuggestions",
      label: springSuggestionsLabel(),
      keybindings: [KeyMod.CtrlCmd | KeyCode.Space],
      precondition: "editorTextFocus && !editorReadonly",
      run: open,
    });
    return () => {
      active.current = undefined;
      action?.dispose();
    };
  }, [editorRef, open]);

  async function choose(text: string) {
    const target = active.current;
    if (!target || target.checking || view?.configuration?.kind !== "ready")
      return;
    if (!matchesEditor(target, editorRef.current)) {
      setView({ feedback: "changed" });
      return;
    }

    target.checking = true;
    setView({ ...view, feedback: "checking" });
    const current = await readConfiguration(session, path);
    if (active.current !== target) return;
    if (
      !matchesEditor(target, editorRef.current) ||
      JSON.stringify(current) !== JSON.stringify(view.configuration)
    ) {
      setView({ feedback: "changed" });
      return;
    }

    const { context, pane } = target;
    const insert =
      context.kind === "key" && context.appendSeparator ? `${text}=` : text;
    const { range } = context;
    const column = range.startColumn + insert.length;
    pane.pushUndoStop();
    const applied = pane.executeEdits(
      "grove.springProperties",
      [{ range, text: insert }],
      [
        new Selection(
          range.startLineNumber,
          column,
          range.startLineNumber,
          column,
        ),
      ],
    );
    if (!applied) {
      setView({ feedback: "changed" });
      return;
    }
    pane.pushUndoStop();
    flushSync(close);
    if (editorRef.current === pane) pane.focus();
  }

  return (
    <>
      <button
        type="button"
        className={editorAction}
        aria-haspopup="dialog"
        aria-expanded={!!view}
        onClick={() => void open()}
      >
        {title}
      </button>
      {view && (
        <SpringPropertiesDialog
          prefix={view.context?.kind === "key" ? view.context.prefix : ""}
          propertyName={
            view.context?.kind === "value" ? view.context.key : undefined
          }
          configuration={view.configuration}
          feedback={view.feedback}
          choose={(text) => void choose(text)}
          close={close}
        />
      )}
    </>
  );
}
