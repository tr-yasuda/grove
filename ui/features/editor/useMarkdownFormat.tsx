import { useDismissFileActions } from "./FileActionBar.tsx";
import { editor, Range, Selection } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useId,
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
import { MarkdownHeadingControl } from "./MarkdownHeadingControl.tsx";
import FormatWorker from "./markdownInline.worker.ts?worker";
import type {
  FormatRequest,
  FormatReply,
  LinkInput,
} from "./markdownInline.worker.ts";
import type { InlineFormat } from "./markdownInlineFormat.ts";

const title = tr("Markdown の書式", "Format Markdown");
const linkTitle = tr("Markdown リンクを挿入", "Insert Markdown link");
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
const formatUnavailable = tr(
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
  link: boolean;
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
  const open = useCallback(
    (link: boolean) => {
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
        (link && selection.startLineNumber !== selection.endLineNumber)
          ? link
            ? tr(
                "カーソルか1行の選択範囲を1か所だけ指定してください。",
                "Use a single cursor or a selection on one line.",
              )
            : selectText
          : model.getValueLength() > maxDocumentLength
            ? limit
            : "";
      const label = issue ? "" : model.getValueInRange(selection);
      const blank = link && label && !label.trim();
      setTarget({
        link,
        model,
        version: model.getVersionId(),
        selection,
        label,
        issue: blank
          ? tr(
              "文字を含む範囲を選ぶか、選択を解除してからリンクを挿入してください。",
              "Select text or clear the selection before inserting a link.",
            )
          : issue,
      });
    },
    [editing, enabled],
  );
  useLayoutEffect(() => {
    const pane = editing.current;
    if (!pane || !enabled) return;
    const action = pane.addAction({
      id: "grove.markdown.format",
      label: title,
      contextMenuGroupId: "1_modification",
      precondition: "!editorReadonly",
      run: () => open(false),
    });
    const insert = pane.addAction({
      id: "grove.markdown.insertLink",
      label: linkTitle,
      contextMenuGroupId: "1_modification",
      precondition: "!editorReadonly",
      run: () => open(true),
    });
    return () => {
      action.dispose();
      insert.dispose();
      setTarget(undefined);
    };
  }, [session, path, editing, enabled, open]);
  return {
    action: enabled && <FormatAction title={title} open={() => open(false)} />,
    linkAction: enabled && (
      <FormatAction title={linkTitle} open={() => open(true)} />
    ),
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

function FormatAction({ open, title }: { open: () => void; title: string }) {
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
  const formId = useId();
  const unavailable = target.link
    ? tr(
        "リンクを挿入できませんでした。原稿と選択範囲を確認してやり直してください。",
        "Could not insert the link. Check the document and selection and try again.",
      )
    : formatUnavailable;
  const heading = target.link ? linkTitle : title;
  const [error, setError] = useState(target.issue);
  const [busy, setBusy] = useState(false);
  const stop = useRef<() => void>(undefined);
  useLayoutEffect(() => () => stop.current?.(), []);
  const { selection, model, version } = target;
  const [level, setLevel] = useState<number>();
  const current = useCallback(() => {
    const pane = editing.current;
    const selections = pane?.getSelections();
    if (
      !pane ||
      pane.getModel() !== model ||
      model.isDisposed() ||
      model.getVersionId() !== version ||
      pane.inComposition ||
      pane.getDomNode()?.closest("[data-editor-composing]") ||
      pane.getOption(editor.EditorOption.readOnly) ||
      selections?.length !== 1 ||
      !selection.equalsSelection(selections[0])
    )
      return;
    return pane;
  }, [editing, model, selection, version]);
  function apply(reply: FormatReply) {
    if ("issue" in reply) {
      if (target.link) {
        setError(linkIssue(reply.issue));
        return;
      }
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
      (target.link
        ? start !== end || end !== from + text.length
        : start >= end) ||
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
  function choose(format: InlineFormat | LinkInput) {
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
        ...(typeof format === "string" ? { format } : format),
      } satisfies FormatRequest);
    } catch {
      stop.current?.();
      setBusy(false);
      setError(unavailable);
    }
  }
  return (
    <Modal title={heading} close={close}>
      <section className="dialog grid w-[min(440px,calc(100vw-1.5rem))]! min-w-0 gap-3 text-sm">
        <h3 className="m-0!">{heading}</h3>
        {!target.issue && target.link && (
          <LinkForm
            formId={formId}
            selected={target.label}
            busy={busy}
            choose={choose}
            fail={setError}
          />
        )}
        {!target.issue && !target.link && (
          <>
            {level === undefined &&
              (selection.isEmpty() ||
              selection.startLineNumber !== selection.endLineNumber ? (
                <p className="m-0 text-xs">
                  {tr(
                    "文字の装飾は1行内を選択してください。段落の書式はカーソルの位置で変更できます。",
                    "Select text on one line for inline formatting, or choose a paragraph style at the cursor.",
                  )}
                </p>
              ) : (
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
              ))}
            <MarkdownHeadingControl
              current={current}
              selection={selection}
              level={level}
              choose={(next) => {
                setError("");
                setLevel(next);
              }}
              close={close}
              disabled={busy}
            />
          </>
        )}
        {busy && (
          <output>
            {target.link
              ? tr("リンクを確認中", "Checking link")
              : tr("書式を確認中", "Checking formatting")}
          </output>
        )}
        {error && <p role="alert">{error}</p>}
        <footer className="flex justify-end gap-2">
          <button type="button" onClick={close}>
            {tr("キャンセル", "Cancel")}
          </button>
          {!target.issue && target.link && (
            <button
              type="submit"
              form={formId}
              className="primary"
              disabled={busy}
            >
              {tr("挿入", "Insert")}
            </button>
          )}
        </footer>
      </section>
    </Modal>
  );
}
function linkIssue(issue: string) {
  switch (issue) {
    case "limit":
      return limit;
    case "heading":
      return tr(
        "見出しへのリンク先が変わります。見出しの文字を選択してから挿入してください。",
        "This would change the heading ID. Select existing heading text first.",
      );
    case "label":
      return tr("表示テキストを入力してください。", "Enter link text.");
    case "title":
      return tr(
        "タイトルは1行で入力してください。",
        "Enter a single-line title.",
      );
    case "destination":
      return tr(
        "相対パス、#見出し、https://、http://、mailto: のいずれかを入力してください。",
        "Use a relative path, #heading, https://, http:// or mailto:.",
      );
    default:
      return tr(
        "この位置では本文の構造が変わります。通常の段落内で選び直してください。",
        "This would change the surrounding Markdown. Choose text in a paragraph.",
      );
  }
}
function LinkForm({
  formId,
  selected,
  busy,
  choose,
  fail,
}: {
  formId: string;
  selected: string;
  busy: boolean;
  choose: (input: LinkInput) => void;
  fail: (error: string) => void;
}) {
  const [label, setLabel] = useState(selected.trim());
  const [destination, setDestination] = useState("");
  const [title, setTitle] = useState("");
  const composing = useRef(false);
  const guardIme: React.KeyboardEventHandler<HTMLInputElement> = (e) => {
    if (
      (e.nativeEvent.isComposing ||
        composing.current ||
        e.nativeEvent.keyCode === 229) &&
      (e.key === "Enter" || e.key === "Escape")
    ) {
      e.stopPropagation();
      e.preventDefault();
    }
  };
  return (
    <form
      onChange={() => fail("")}
      className="grid min-w-0 gap-3"
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={() => {
        composing.current = false;
      }}
      id={formId}
      onPaste={(e) => {
        if (/[\r\n]/.test(e.clipboardData.getData("text/plain"))) {
          e.preventDefault();
          fail(
            tr(
              "複数行の貼り付けはできません。1行だけコピーしてください。",
              "Copy a single line to paste here.",
            ),
          );
        }
      }}
      onSubmit={(e) => {
        e.preventDefault();
        if (!composing.current && !busy)
          choose({ format: "link", label, destination, title });
      }}
    >
      <label className="grid min-w-0 gap-1">
        {tr("リンク先", "Link destination")}
        <input
          onKeyDown={guardIme}
          data-dialog-initial-focus
          className="min-w-0"
          autoComplete="off"
          placeholder="guide.md#setup"
          value={destination}
          disabled={busy}
          onChange={(e) => setDestination(e.target.value)}
        />
      </label>
      <label className="grid min-w-0 gap-1">
        {selected
          ? tr(
              "表示テキスト（選択した Markdown）",
              "Link text (selected Markdown)",
            )
          : tr("表示テキスト（Markdown）", "Link text (Markdown)")}
        <input
          onKeyDown={guardIme}
          className="min-w-0"
          value={label}
          readOnly={!!selected}
          title={
            selected
              ? tr("選択した文字を使います", "Uses the selected text")
              : undefined
          }
          disabled={busy}
          onChange={(e) => setLabel(e.target.value)}
        />
      </label>
      <label className="grid min-w-0 gap-1">
        {tr("タイトル（任意）", "Title (optional)")}
        <input
          onKeyDown={guardIme}
          className="min-w-0"
          value={title}
          disabled={busy}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
    </form>
  );
}
