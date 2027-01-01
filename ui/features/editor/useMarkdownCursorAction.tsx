import type { editor, Selection } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useLayoutEffect,
  useState,
  type ComponentType,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { tr } from "../../shared/ja.ts";
import { useDismissFileActions } from "./FileActionBar.tsx";
import { editorAction } from "./editorStyles.ts";
// 上限を超える原稿を Worker に転送しない。
const maxDocumentLength = 512 * 1024;
type Target = {
  model: editor.ITextModel;
  version: number;
  selection: Selection;
  issue: string;
};
type Editing = RefObject<editor.IStandaloneCodeEditor | null>;
export type CursorDialogProps = {
  target: Target;
  editing: Editing;
  close: () => void;
};
export function useMarkdownCursorAction(
  session: string,
  path: string,
  available: boolean,
  editing: Editing,
  {
    id,
    title,
    outside,
    Dialog,
  }: {
    id: string;
    title: string;
    outside: string;
    Dialog: ComponentType<CursorDialogProps>;
  },
) {
  const enabled = available && /\.(md|markdown)$/i.test(path);
  const [target, setTarget] = useState<Target>();
  const open = useCallback(() => {
    const pane = editing.current;
    const model = pane?.getModel();
    const selections = pane?.getSelections();
    if (
      !enabled ||
      !pane ||
      !model ||
      !selections?.length ||
      pane.inComposition ||
      pane.getDomNode()?.closest("[data-editor-composing]")
    )
      return;
    const selection = selections[0];
    const issue =
      selections.length !== 1 || !selection.isEmpty()
        ? outside
        : model.getValueLength() > maxDocumentLength
          ? tr(
              "原稿が大きすぎます。文書を分けてください。",
              "The document is too large. Split it first.",
            )
          : "";
    setTarget({ model, version: model.getVersionId(), selection, issue });
  }, [enabled, editing, outside]);
  useLayoutEffect(() => {
    const pane = editing.current;
    if (!pane || !enabled) return;
    const action = pane.addAction({
      id,
      label: title,
      contextMenuGroupId: "1_modification",
      precondition: "!editorReadonly",
      run: open,
    });
    return () => {
      action.dispose();
      setTarget(undefined);
    };
  }, [session, path, enabled, editing, open, id, title]);
  return {
    action: enabled && <CursorAction open={open} title={title} />,
    panel: enabled && target && (
      <Dialog
        editing={editing}
        target={target}
        close={() => {
          flushSync(() => setTarget(undefined));
          if (editing.current?.getModel() === target.model)
            editing.current.focus();
        }}
      />
    ),
  };
}
function CursorAction({ open, title }: { open: () => void; title: string }) {
  const dismiss = useDismissFileActions();
  return (
    <button
      type="button"
      className={editorAction}
      aria-haspopup="dialog"
      onClick={() => {
        open();
        dismiss?.();
      }}
    >
      {title}
    </button>
  );
}
