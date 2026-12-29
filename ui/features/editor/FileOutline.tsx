import type { editor } from "monaco-editor/editor/editor.api.js";
import { type RefObject, useRef, useState } from "react";
import { FileCode2 } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { editorAction } from "./editorStyles.ts";

const OUTLINE_ACTION = "editor.action.quickOutline";
const LANGUAGE_SERVICE_RETRY_MS = 50;
const LANGUAGE_SERVICE_TIMEOUT_MS = 5_000;
const outlineLanguages = new Set([
  "typescript",
  "javascript",
  "json",
  "html",
  "handlebars",
  "razor",
  "css",
  "scss",
  "less",
]);

export function FileOutline({
  language,
  editorRef,
}: {
  language: string;
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>;
}) {
  const [status, setStatus] = useState<"loading" | "failed" | "changed">();
  const pending = useRef<symbol | undefined>(undefined);
  if (!outlineLanguages.has(language)) return null;
  const label = tr("ファイル構造", "File structure");

  function cancelWait() {
    if (!pending.current) return;
    pending.current = undefined;
    setStatus(undefined);
  }

  async function open(button: HTMLButtonElement) {
    if (pending.current) return;
    const pane = editorRef.current;
    const action = pane?.getAction(OUTLINE_ACTION);
    if (!pane || !action) {
      setStatus("failed");
      return;
    }
    const request = Symbol();
    pending.current = request;
    button.focus();
    const stillOpen = () => button.isConnected && editorRef.current === pane;
    const deadline = performance.now() + LANGUAGE_SERVICE_TIMEOUT_MS;
    // Monaco loads providers after creating the model and ignores the action
    // until a provider registers. Its public API has no provider-ready event.
    if (!action.isSupported()) setStatus("loading");
    while (!action.isSupported() && performance.now() < deadline) {
      await new Promise((resolve) =>
        setTimeout(resolve, LANGUAGE_SERVICE_RETRY_MS),
      );
      if (!stillOpen() || pending.current !== request) return;
    }
    pending.current = undefined;
    if (!action.isSupported()) {
      setStatus("failed");
      return;
    }
    setStatus(undefined);
    pane.focus();
    const stopWatching = closeOutlineWhenEdited(pane, () =>
      setStatus("changed"),
    );
    try {
      await action.run();
    } catch {
      stopWatching();
      if (stillOpen()) setStatus("failed");
    }
  }

  return (
    <>
      <button
        className={editorAction}
        type="button"
        title={tr(
          "ファイル構造（Ctrl/Cmd+Shift+O。キー設定を優先）",
          "File structure (Ctrl/Cmd+Shift+O. Custom shortcuts take priority.)",
        )}
        data-file-outline
        aria-busy={status === "loading"}
        onClick={(event) => void open(event.currentTarget)}
        onBlur={cancelWait}
        onKeyDown={(event) => {
          if (!pending.current || event.key !== "Escape") return;
          event.preventDefault();
          cancelWait();
          editorRef.current?.focus();
        }}
      >
        <FileCode2 size={14} aria-hidden="true" />
        <span data-file-action-label className="@max-[560px]:sr-only">
          {label}
        </span>
      </button>
      <output
        hidden={!status}
        className="order-last basis-full whitespace-normal pb-1 text-[#a8b6ae]"
      >
        {status === "loading" && tr("構造を読み込み中…", "Loading structure…")}
        {status === "failed" &&
          tr(
            "ファイル構造をもう一度開いてください。",
            "Open File structure again to retry.",
          )}
        {status === "changed" &&
          tr(
            "本文が更新されました。ファイル構造を開き直してください。",
            "The file changed. Reopen File structure.",
          )}
      </output>
    </>
  );
}

function closeOutlineWhenEdited(
  pane: editor.IStandaloneCodeEditor,
  onClose: () => void,
) {
  // Monaco reuses the ranges it captured when the picker opened. Formatting
  // can move those ranges without unmounting the editor.
  const subscriptions = [
    pane.onDidChangeModelContent(() => {
      stop();
      if (!pane.hasWidgetFocus() || pane.hasTextFocus()) return;
      pane.focus();
      onClose();
    }),
    pane.onDidFocusEditorText(stop),
    pane.onDidBlurEditorWidget(stop),
    pane.onDidDispose(stop),
  ];
  function stop() {
    for (const subscription of subscriptions) subscription.dispose();
  }
  return stop;
}
