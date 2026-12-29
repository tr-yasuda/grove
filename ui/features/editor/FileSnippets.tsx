import type { editor } from "monaco-editor/editor/editor.api.js";
import { type RefObject, useEffect } from "react";
import { Pencil } from "../../shared/icons.ts";
import { editorAction } from "./editorStyles.ts";
import { registerSnippetCompletion } from "./snippetCompletion.ts";
import { snippetsTitle, useSnippetLibrary } from "./SnippetLibrary.tsx";

export function FileSnippets({
  editorRef,
}: {
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>;
}) {
  const { attachEditor, insertTexts, readInsertTexts, openManager } =
    useSnippetLibrary();

  useEffect(() => {
    const pane = editorRef.current;
    const model = pane?.getModel();
    if (!pane || !model) return;

    const detach = attachEditor(() => pane.focus());
    const completion = registerSnippetCompletion(
      pane,
      model,
      () => insertTexts.current,
      readInsertTexts,
    );
    return () => {
      completion.dispose();
      detach();
    };
  }, [editorRef, attachEditor, insertTexts, readInsertTexts]);

  return (
    <button
      type="button"
      className={editorAction}
      title={snippetsTitle}
      aria-haspopup="dialog"
      onClick={openManager}
    >
      <Pencil size={14} aria-hidden="true" />
      <span data-file-action-label className="@max-[560px]:sr-only">
        {snippetsTitle}
      </span>
    </button>
  );
}
