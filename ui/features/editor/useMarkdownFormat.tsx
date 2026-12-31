import { useDismissFileActions } from "./FileActionBar.tsx";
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
import { editorAction } from "./editorStyles.ts";
import { applyEditorEdits } from "./applyEditorEdits.ts";
import FormatWorker from "./markdownInline.worker.ts?worker";
import type { FormatRequest, FormatReply } from "./markdownInline.worker.ts";
import type { InlineFormat } from "./markdownInlineFormat.ts";

const title = tr("Markdown の書式", "Format Markdown");
const choices = [
  ["bold", tr("太字", "Bold"), "font-bold"],
  ["italic", tr("斜体", "Italic"), "italic"],
  ["strike", tr("取り消し線", "Strikethrough"), "line-through"],
  ["code", tr("インラインコード", "Inline code"), "font-mono"],
] as const;
const selectText = tr(
  "1行の中で、書式を変えたい文字を1か所だけ選択してください。",
  "Select one range of text within a single line.",
);
const limit = tr(
  "解析できる大きさを超えています。文書か表を分けてください。",
  "The document or table is too large. Split it before formatting.",
);
const unavailable = tr(
  "書式を変更できませんでした。選択範囲を確認してやり直してください。",
  "Could not format the text. Check the selection and try again.",
);
// 解析中は反映を待つため、大きな原稿や処理が長引く場合は手入力に戻す。
const maxDocumentLength = 512 * 1024;
const timeoutMs = 3000;

type Target = {
  model: editor.ITextModel;
  version: number;
  selection: Selection;
  label: string;
  issue: string;
};

export function useMarkdownFormat(
  session: string,
  path: string,
  available: boolean,
  editing: RefObject<editor.IStandaloneCodeEditor | null>,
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
      pane.inComposition ||
      !model ||
      !selections?.length ||
      pane.getDomNode()?.closest("[data-editor-composing]")
    )
      return;
    const selection = selections[0];
    const issue =
      selections.length !== 1 ||
      selection.isEmpty() ||
      selection.startLineNumber !== selection.endLineNumber
        ? selectText
        : model.getValueLength() > maxDocumentLength
          ? limit
          : "";
    setTarget({
      model,
      version: model.getVersionId(),
      selection,
      label: issue ? "" : model.getValueInRange(selection),
      issue,
    });
  }, [editing, enabled]);
  useLayoutEffect(() => {
    const pane = editing.current;
    if (!pane || !enabled) return;
    const action = pane.addAction({
      id: "grove.markdown.format",
      label: title,
      contextMenuGroupId: "1_modification",
      precondition: "editorHasSelection && !editorReadonly",
      run: open,
    });
    return () => {
      action.dispose();
      setTarget(undefined);
    };
  }, [session, path, editing, enabled, open]);
  return {
    action: enabled && <FormatAction open={open} />,
    panel: enabled && target && (
      <FormatDialog
        target={target}
        editing={editing}
        close={() => {
          // The modal keeps Monaco inert until the close has committed.
          flushSync(() => setTarget(undefined));
          if (editing.current?.getModel() === target.model)
            editing.current.focus();
        }}
      />
    ),
  };
}

function FormatAction({ open }: { open: () => void }) {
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

function FormatDialog({
  target,
  editing,
  close,
}: {
  target: Target;
  editing: RefObject<editor.IStandaloneCodeEditor | null>;
  close: () => void;
}) {
  const [error, setError] = useState(target.issue);
  const [busy, setBusy] = useState(false);
  const stop = useRef<() => void>(undefined);
  useLayoutEffect(() => () => stop.current?.(), []);
  const { selection, model, version } = target;
  function current() {
    const pane = editing.current;
    const selections = pane?.getSelections();
    if (
      !pane ||
      pane.getModel() !== model ||
      model.isDisposed() ||
      model.getVersionId() !== version ||
      pane.inComposition ||
      pane.getOption(editor.EditorOption.readOnly) ||
      selections?.length !== 1 ||
      !selection.equalsSelection(selections[0])
    )
      return;
    return pane;
  }
  function apply(reply: FormatReply) {
    if ("issue" in reply) {
      setError(
        reply.issue === "selection"
          ? selectText
          : reply.issue === "limit"
            ? limit
            : tr(
                "この範囲では前後の Markdown を保てません。括弧や記号の内側の文字を選び直してください。",
                "This would change surrounding Markdown. Reselect the text inside the punctuation or delimiters.",
              ),
      );
      return;
    }
    const pane = current();
    if (!pane) {
      setError(unavailable);
      return;
    }
    const { from, to, start, end, text } = reply.edit;
    const line = selection.startLineNumber;
    const base = model.getOffsetAt({ lineNumber: line, column: 1 });
    const lineEnd = base + model.getLineLength(line);
    if (
      ![from, to, start, end].every(Number.isInteger) ||
      from < base ||
      to > lineEnd ||
      to < from ||
      start < from ||
      end > from + text.length ||
      start >= end ||
      /[\r\n]/.test(text)
    ) {
      setError(unavailable);
      return;
    }
    const replacement = Range.fromPositions(
      model.getPositionAt(from),
      model.getPositionAt(to),
    );
    const range = new Range(line, start - base + 1, line, end - base + 1);
    if (
      !applyEditorEdits(
        pane,
        model,
        "markdown-format",
        [{ range: replacement, text }],
        [Selection.fromRange(range, selection.getDirection())],
      )
    ) {
      setError(unavailable);
      return;
    }
    close();
  }
  function choose(format: InlineFormat) {
    if (!current()) {
      setError(unavailable);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const worker = new FormatWorker();
      const timer = setTimeout(fail, timeoutMs);
      function finish() {
        clearTimeout(timer);
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
        worker.terminate();
        stop.current = undefined;
      }
      function fail() {
        finish();
        setBusy(false);
        setError(unavailable);
      }
      stop.current = finish;
      worker.onerror = worker.onmessageerror = fail;
      worker.onmessage = ({ data }: MessageEvent<FormatReply>) => {
        finish();
        setBusy(false);
        apply(data);
      };
      worker.postMessage({
        source: model.getValue(),
        start: model.getOffsetAt(selection.getStartPosition()),
        end: model.getOffsetAt(selection.getEndPosition()),
        format,
      } satisfies FormatRequest);
    } catch {
      stop.current?.();
      setBusy(false);
      setError(unavailable);
    }
  }
  return (
    <Modal title={title} close={close}>
      <section className="dialog grid w-[min(440px,calc(100vw-1.5rem))]! min-w-0 gap-3 text-sm">
        <h3 className="m-0!">{title}</h3>
        {!target.issue && (
          <>
            <div className="max-h-24 overflow-auto rounded border border-white/15 bg-black/20 p-2 whitespace-pre-wrap wrap-anywhere">
              {target.label}
            </div>
            <p className="m-0">
              {tr(
                "同じ書式をもう一度選ぶと解除します。",
                "Choose the same format again to remove it.",
              )}
            </p>
            <div className="grid grid-cols-2 gap-2">
              {choices.map(([format, label, style]) => (
                <button
                  type="button"
                  className={`min-h-9 border! border-white/15! bg-white/5! whitespace-normal hover:bg-grove-sel! ${style}`}
                  key={format}
                  disabled={busy}
                  onClick={() => choose(format)}
                >
                  {label}
                </button>
              ))}
            </div>
          </>
        )}
        {busy && <output>{tr("書式を確認中", "Checking formatting")}</output>}
        {error && <p role="alert">{error}</p>}
        <footer className="flex justify-end">
          <button type="button" onClick={close}>
            {tr("キャンセル", "Cancel")}
          </button>
        </footer>
      </section>
    </Modal>
  );
}
