import {
  lazy,
  Suspense,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { tr } from "../../shared/ja.ts";
import { editorAction, editorPanel } from "./editorStyles.ts";

const Markdown = lazy(async () => ({
  default: (await import("../preview/MarkdownPreview.tsx")).MarkdownPreview,
}));

// Dense tables spend more time in sanitization and layout than parsing.
// Limit both long lines and many short rows, and coalesce a burst of typing.
const maxLiveLength = 32768;
const maxLiveLines = 1024;
const typingPauseMs = 200;

export function LiveMarkdown({
  pane,
  model,
}: {
  pane: editor.IStandaloneCodeEditor;
  model: editor.ITextModel;
}) {
  const [text, setText] = useState(() => model.getValue());
  const displayedVersion = useRef(model.getAlternativeVersionId());
  const [pending, setPending] = useState<"automatic" | "manual">();
  const panel = useRef<HTMLElement>(null);
  const refresh = useCallback(() => {
    if (model.isDisposed() || pane.getModel() !== model) return;
    displayedVersion.current = model.getAlternativeVersionId();
    setText(model.getValue());
    setPending(undefined);
  }, [model, pane]);
  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let composing = false;
    let waitingForComposition = false;
    function schedule() {
      clearTimeout(timer);
      timer = undefined;
      waitingForComposition = composing;
      if (model.isDisposed() || pane.getModel() !== model) return;
      if (model.getAlternativeVersionId() === displayedVersion.current) {
        setPending(undefined);
        return;
      }
      const manual =
        model.getValueLength() > maxLiveLength ||
        model.getLineCount() > maxLiveLines;
      if (panel.current?.contains(document.activeElement))
        panel.current.focus({ preventScroll: true });
      setPending(manual ? "manual" : "automatic");
      if (!manual && !composing)
        timer = setTimeout(() => {
          timer = undefined;
          refresh();
        }, typingPauseMs);
    }
    function finishComposition() {
      composing = false;
      if (waitingForComposition) schedule();
    }
    const subscriptions = [
      model.onDidChangeContent(schedule),
      pane.onDidCompositionStart(() => {
        composing = true;
        if (timer !== undefined) schedule();
      }),
      pane.onDidCompositionEnd(finishComposition),
      pane.onDidBlurEditorText(finishComposition),
    ];
    return () => {
      clearTimeout(timer);
      subscriptions.forEach((subscription) => subscription.dispose());
    };
  }, [pane, model, refresh]);
  return (
    <section
      ref={panel}
      tabIndex={-1}
      aria-label={tr("Markdown プレビュー", "Markdown preview")}
      className={`document-preview ${editorPanel} font-sans text-[14px] leading-[1.6] text-[#dbe4df]`}
    >
      {pending && (
        <div className="sticky top-0 z-10 bg-[#141b18] text-xs text-[#bccdc4]">
          {pending === "manual" ? (
            <>
              {tr(
                "文書が大きいため、編集前の内容を表示しています。",
                "Large document. Showing the previous version.",
              )}{" "}
              <button
                className={editorAction}
                type="button"
                onClick={() => {
                  panel.current?.focus({ preventScroll: true });
                  refresh();
                }}
              >
                {tr("表示を更新", "Refresh preview")}
              </button>
            </>
          ) : (
            tr("更新中…", "Updating…")
          )}
        </div>
      )}
      <div inert={!!pending} aria-busy={!!pending}>
        <Suspense>
          <Markdown key={text} text={text} stale={!!pending} />
        </Suspense>
      </div>
    </section>
  );
}
