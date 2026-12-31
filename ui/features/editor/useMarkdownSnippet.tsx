import { editor, Range, Selection } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";
import { useDismissFileActions } from "./FileActionBar.tsx";
import { editorAction } from "./editorStyles.ts";
import { applyEditorEdits } from "./applyEditorEdits.ts";
import SnippetWorker from "./markdownSnippet.worker.ts?worker";
import type { SnippetRequest, SnippetReply } from "./markdownSnippet.worker.ts";

const title = tr("Markdown のコード例", "Check Markdown snippet");
const failed = tr(
  "解析できませんでした。例を短くして再試行してください。",
  "Could not analyze the example. Shorten it and try again.",
);
const outside = tr(
  "文書直下で言語を js、javascript、ts、typescript のいずれかに指定し、コードブロック内にカーソルを1つ置いてください。",
  "Place one cursor inside a top-level fenced block marked js, javascript, ts or typescript.",
);
const stale = tr(
  "原稿かカーソル位置が変わりました。もう一度開いてください。",
  "The document or cursor changed. Reopen the dialog.",
);
// 長大な原稿の転送と不完全なコードの解析で、編集への復帰を妨げない。
const maxDocumentLength = 512 * 1024;
const timeoutMs = 5000;
type Target = {
  model: editor.ITextModel;
  version: number;
  selection: Selection;
  issue: string;
};
type Editing = RefObject<editor.IStandaloneCodeEditor | null>;
export function useMarkdownSnippet(
  session: string,
  path: string,
  available: boolean,
  editing: Editing,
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
  }, [enabled, editing]);
  useLayoutEffect(() => {
    const pane = editing.current;
    if (!pane || !enabled) return;
    const action = pane.addAction({
      id: "grove.markdown.snippet",
      label: title,
      contextMenuGroupId: "1_modification",
      precondition: "!editorReadonly",
      run: open,
    });
    return () => {
      action.dispose();
      setTarget(undefined);
    };
  }, [session, path, enabled, editing, open]);
  return {
    action: enabled && <SnippetAction open={open} />,
    panel: enabled && target && (
      <SnippetDialog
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
function SnippetAction({ open }: { open: () => void }) {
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

type Analysis = Extract<SnippetReply, { start: number }>;
type AnalysisView = Omit<Analysis, "diagnostics"> & {
  diagnostics: (Analysis["diagnostics"][number] & {
    lineNumber: number;
    column: number;
  })[];
};

function SnippetDialog({
  editing,
  target,
  close,
}: {
  editing: Editing;
  target: Target;
  close: () => void;
}) {
  const { model, selection, version } = target;
  const [result, setResult] = useState<AnalysisView>();
  const [error, setError] = useState(target.issue);
  const firstChoice = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (result) firstChoice.current?.focus();
  }, [result]);
  useLayoutEffect(() => {
    if (target.issue) return;
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function finish() {
      clearTimeout(timer);
      if (worker) {
        worker.onmessage = null;
        worker.onmessageerror = worker.onerror = null;
        worker.terminate();
        worker = undefined;
      }
    }
    function fail() {
      finish();
      setError(failed);
    }
    try {
      worker = new SnippetWorker();
      timer = setTimeout(fail, timeoutMs);
      worker.onmessageerror = worker.onerror = fail;
      worker.onmessage = ({ data }: MessageEvent<SnippetReply>) => {
        finish();
        if ("issue" in data)
          setError(data.issue === "outside" ? outside : failed);
        else if (
          model.isDisposed() ||
          model.getVersionId() !== version ||
          editing.current?.getModel() !== model
        )
          setError(stale);
        else
          setResult({
            ...data,
            diagnostics: data.diagnostics.map((item) => {
              const { lineNumber, column } = model.getPositionAt(
                data.start + item.from,
              );
              return { ...item, lineNumber, column };
            }),
          });
      };
      worker.postMessage({
        source: model.getValue(),
        offset: model.getOffsetAt(selection.getStartPosition()),
      } satisfies SnippetRequest);
    } catch {
      fail();
    }
    return finish;
  }, [target, model, selection, version, editing]);
  function choose({
    from,
    to,
    text,
  }: {
    from: number;
    to: number;
    text?: string;
  }) {
    const pane = editing.current;
    const selections = pane?.getSelections();
    if (
      !pane ||
      !result ||
      model.isDisposed() ||
      pane.getModel() !== model ||
      model.getVersionId() !== version ||
      pane.inComposition ||
      pane.getOption(editor.EditorOption.readOnly) ||
      selections?.length !== 1 ||
      !selection.equalsSelection(selections[0])
    ) {
      setError(stale);
      return;
    }
    const { start, end } = result;
    const offset = model.getOffsetAt(selection.getStartPosition()) - start;
    if (
      ![start, end, from, to].every(Number.isInteger) ||
      start < 0 ||
      end > model.getValueLength() ||
      from < 0 ||
      to < from ||
      start + to > end ||
      (text !== undefined &&
        (!text || /[\r\n]/.test(text) || offset < from || offset > to))
    ) {
      setError(failed);
      return;
    }
    const range = Range.fromPositions(
      model.getPositionAt(start + from),
      model.getPositionAt(start + to),
    );
    if (text === undefined) {
      pane.setSelection(range);
      pane.revealRangeInCenterIfOutsideViewport(range);
    } else {
      if (
        range.startLineNumber !== range.endLineNumber ||
        !applyEditorEdits(
          pane,
          model,
          "markdown-snippet",
          [{ range, text }],
          [
            Selection.fromPositions(
              range.getStartPosition().delta(0, text.length),
            ),
          ],
        )
      ) {
        setError(failed);
        return;
      }
    }
    close();
  }
  return (
    <Modal title={title} close={close}>
      <section className="dialog grid w-[min(510px,calc(100vw-1.5rem))]! min-w-0 gap-3 text-sm">
        <h3 className="m-0!">{title}</h3>
        {error ? (
          <p role="alert">{error}</p>
        ) : !result ? (
          <output>{tr("コード例を解析中…", "Analyzing example…")}</output>
        ) : (
          <>
            <p className="m-0 text-[#c3d2cb]">
              {result.language === "js" ? "JavaScript" : "TypeScript"} ·{" "}
              {tr(
                "この例だけを解析します。コードは実行しません。",
                "Only this example is analyzed. No code is run.",
              )}
            </p>
            <div className="grid min-w-0 gap-1">
              <strong>
                {tr("カーソル位置の候補", "Suggestions at cursor")}
              </strong>
              <div className="grid max-h-40 min-w-0 overflow-auto">
                {result.suggestions.map((item, index) => (
                  <button
                    type="button"
                    key={item.label}
                    ref={index === 0 ? firstChoice : undefined}
                    className="min-h-8 text-left! font-mono whitespace-normal wrap-anywhere hover:bg-grove-sel!"
                    onClick={() => choose(item)}
                  >
                    {item.label}
                  </button>
                ))}
                {!result.suggestions.length &&
                  tr("候補はありません。", "No suggestions.")}
              </div>
            </div>
            <div className="grid min-w-0 gap-1">
              <strong>{tr("構文エラーに移動", "Go to syntax error")}</strong>
              <div className="grid max-h-40 min-w-0 overflow-auto">
                {result.diagnostics.map((item, index) => {
                  return (
                    <button
                      type="button"
                      key={index}
                      ref={
                        !result.suggestions.length && index === 0
                          ? firstChoice
                          : undefined
                      }
                      className="min-h-8 text-left! whitespace-normal wrap-anywhere hover:bg-grove-sel!"
                      onClick={() => choose(item)}
                    >
                      <span className="font-mono text-amber-300">
                        {item.lineNumber}:{item.column}
                      </span>{" "}
                      {item.message}
                    </button>
                  );
                })}
                {!result.diagnostics.length &&
                  tr(
                    "構文エラーは報告されていません。",
                    "No syntax errors reported.",
                  )}
              </div>
            </div>
          </>
        )}
        <footer className="flex justify-end">
          <button type="button" onClick={close}>
            {tr("原稿に戻る", "Back to document")}
          </button>
        </footer>
      </section>
    </Modal>
  );
}
