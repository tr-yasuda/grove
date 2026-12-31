import { editor } from "monaco-editor/editor/editor.api.js";
import { useCallback, useLayoutEffect, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { tr } from "../../shared/ja.ts";
import { GitSelectionHistory } from "./GitSelectionHistory.tsx";
import { editorAction, editorError } from "./editorStyles.ts";

const title = tr("選択範囲の Git 履歴", "Git history for selection");
type SelectedRows = {
  session: string;
  path: string;
  source: string;
  start: number;
  end: number;
};

export function useSelectionHistory(
  session: string,
  path: string,
  enabled: boolean,
  editing: RefObject<editor.IStandaloneCodeEditor | null>,
) {
  const [selection, setSelection] = useState<SelectedRows>();
  const [multiple, setMultiple] = useState(false);
  const open = useCallback(() => {
    const pane = editing.current;
    const model = pane?.getModel();
    const selections = pane?.getSelections();
    if (
      !enabled ||
      !pane ||
      !model ||
      !selections ||
      pane.getDomNode()?.closest("[data-editor-composing]")
    )
      return;
    if (selections.length !== 1) {
      setMultiple(true);
      return;
    }
    const range = selections[0];
    const start = range.startLineNumber;
    const end =
      range.endColumn === 1 && range.endLineNumber > start
        ? range.endLineNumber - 1
        : range.endLineNumber;
    setMultiple(false);
    setSelection({
      session,
      path,
      source: model.getValue(editor.EndOfLinePreference.LF, true),
      start,
      end,
    });
  }, [enabled, editing, session, path]);
  useLayoutEffect(() => {
    const pane = editing.current;
    if (!enabled || !pane) return;
    const action = pane.addAction({
      id: "grove.git.selectionHistory",
      label: title,
      contextMenuGroupId: "navigation",
      run: open,
    });
    const listener = pane.onDidChangeCursorSelection(() => setMultiple(false));
    return () => {
      action.dispose();
      listener.dispose();
      setSelection(undefined);
      setMultiple(false);
    };
  }, [session, path, enabled, editing, open]);
  return {
    action: enabled && (
      <button type="button" className={editorAction} onClick={open}>
        {title}
      </button>
    ),
    panel:
      enabled &&
      (multiple ? (
        <p role="alert" className={editorError}>
          {tr(
            "選択範囲を一つにしてから履歴を開いてください。",
            "Select a single range to view its history.",
          )}
        </p>
      ) : (
        selection?.session === session &&
        selection.path === path && (
          <GitSelectionHistory
            {...selection}
            close={() => {
              flushSync(() => setSelection(undefined));
              editing.current?.focus();
            }}
          />
        )
      )),
  };
}
