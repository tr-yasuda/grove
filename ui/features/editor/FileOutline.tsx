import type { editor } from "monaco-editor/editor/editor.api.js";
import { type RefObject, useState } from "react";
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
  const [status, setStatus] = useState<"loading" | "failed">();
  if (!outlineLanguages.has(language)) return null;
  const label = tr("ファイル構造", "File structure");

  async function open(button: HTMLButtonElement) {
    if (status === "loading") return;
    const pane = editorRef.current;
    const action = pane?.getAction(OUTLINE_ACTION);
    if (!pane || !action) {
      setStatus("failed");
      return;
    }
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
      if (!stillOpen()) return;
      if (document.activeElement !== button) {
        setStatus(undefined);
        return;
      }
    }
    if (!action.isSupported()) {
      setStatus("failed");
      return;
    }
    setStatus(undefined);
    pane.focus();
    try {
      await action.run();
    } catch {
      if (stillOpen()) setStatus("failed");
    }
  }

  return (
    <>
      <button
        className={editorAction}
        type="button"
        title={`${label} (Ctrl/Cmd+Shift+O)`}
        aria-busy={status === "loading"}
        onClick={(event) => void open(event.currentTarget)}
        onKeyDown={(event) => {
          if (status !== "loading" || event.key !== "Escape") return;
          event.preventDefault();
          editorRef.current?.focus();
        }}
      >
        <FileCode2 size={14} aria-hidden="true" />
        {label}
      </button>
      <output hidden={!status} className="text-[#a8b6ae]">
        {status === "loading"
          ? tr("構造を読み込み中…", "Loading structure…")
          : status === "failed"
            ? tr(
                "ファイル構造をもう一度開いてください。",
                "Open File structure again to retry.",
              )
            : ""}
      </output>
    </>
  );
}
