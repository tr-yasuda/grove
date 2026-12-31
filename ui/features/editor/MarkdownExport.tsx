import { call } from "../../shared/bridge.ts";
import { prepareWord } from "../preview/prepareWord.ts";
import { type RefObject, useState } from "react";
import { createPortal } from "react-dom";
import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  TableCellLimitError,
  TableParsingLimitError,
} from "../preview/markdownTableLimit.ts";
import {
  WordLimitError,
  WordCharacterError,
  checkWordCharacters,
} from "../preview/wordLimits.ts";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";
import { useDismissFileActions } from "./FileActionBar.tsx";
import { editorAction } from "./editorStyles.ts";

// Parsing and sanitizing the entire document runs on the renderer thread.
const maxDocumentLength = 524288;
// Keep the URL alive until the browser has accepted the download request.
const downloadLifetimeMs = 1000;
// Markup may exceed the desktop IPC limit even for a short list-heavy source.
const maxPrintDocumentLength = 4 * 1024 * 1024;

function downloadDocument(blob: Blob, name: string) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  setTimeout(() => URL.revokeObjectURL(url), downloadLifetimeMs);
  link.href = url;
  link.download = name;
  link.click();
}

export function MarkdownExport({
  format = "html",
  path,
  editing,
  waiting,
}: {
  format?: "html" | "docx" | "pdf";
  path: string;
  editing: RefObject<editor.ICodeEditor | null>;
  waiting: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dismiss = useDismissFileActions();
  const pdf = format === "pdf";
  const word = format === "docx";
  const title = word
    ? tr("Word に書き出す", "Export to Word")
    : pdf
      ? tr("PDF に書き出す", "Export to PDF")
      : tr("HTML に書き出す", "Export to HTML");
  const base =
    path
      .split("/")
      .at(-1)
      ?.replace(/\.(md|markdown)$/i, "") || "document";
  const name = base.replace(/[\\:*?"<>|\p{Cc}\p{Cf}]/gu, "_") + "." + format;
  function close() {
    if (!busy) setOpen(false);
  }
  async function download() {
    if (busy) return;
    const pane = editing.current;
    const model = pane?.getModel();
    if (!pane || !model || waiting || model.isDisposed()) {
      setError(
        tr("元の文書を開き直してください。", "Reopen the original document."),
      );
      return;
    }
    if (model.getValueLength() > maxDocumentLength) {
      setError(
        tr(
          "本文を524,288 UTF-16 コード単位以内にしてください。",
          "Limit the document to 524,288 UTF-16 code units.",
        ),
      );
      return;
    }
    const version = model.getVersionId();
    setError("");
    setBusy(true);
    try {
      const { markdownHtml, markdownWordBody } =
        await import("../preview/markdownHtml.ts");
      const changed = () =>
        editing.current !== pane ||
        pane.getModel() !== model ||
        model.isDisposed() ||
        model.getVersionId() !== version;
      const reportChange = () =>
        setError(
          tr(
            "本文が変わりました。内容を確認してからもう一度お試しください。",
            "The document changed. Review it and try again.",
          ),
        );
      if (changed()) return reportChange();
      const text = model.getValue();
      let documentBlob: Blob;
      if (format === "docx") {
        checkWordCharacters(text);
        documentBlob = await prepareWord(markdownWordBody(text));
      } else {
        const html = markdownHtml(text, base, format);
        if (pdf && html.length > maxPrintDocumentLength) {
          setError(
            tr(
              "印刷用のデータが大きすぎます。文書を分けて書き出してください。",
              "The print data is too large. Split the document and export each part.",
            ),
          );
          return;
        }
        documentBlob = pdf
          ? new Blob([Uint8Array.from(await call("renderMarkdownPdf", html))], {
              type: "application/pdf",
            })
          : new Blob([html], { type: "text/html;charset=utf-8" });
      }
      if (changed()) return reportChange();
      downloadDocument(documentBlob, name);
      setOpen(false);
    } catch (error) {
      if (error instanceof WordCharacterError) {
        setError(
          tr(
            "Word で使えない制御文字などがあります。端末の色指定などを取り除いてから、もう一度お試しください。",
            "Remove unsupported characters such as terminal color codes, then try again.",
          ),
        );
        return;
      }
      if (error instanceof WordLimitError) {
        setError(
          tr(
            "Word 用に文書を分けてください。表は63列、リストは9階層、箇条書きと番号付きリストは合計512個、本文の要素は20,000個までです。",
            "Split the document for Word. Use at most 63 columns, 9 list levels, 512 lists in total and 20,000 elements.",
          ),
        );
        return;
      }
      if (error instanceof TableParsingLimitError) {
        setError(
          tr(
            "表の解析回数が上限に達しました。引用の各行に引用記号（>）を付けるか、表を別の文書に分けてください。",
            "Table parsing limit reached. Add a quote marker (>) to each quoted line or move tables to a separate document.",
          ),
        );
        return;
      }
      if (error instanceof TableCellLimitError) {
        setError(
          tr(
            "表のセルは見出しと空欄を含めて合計10,000個までです。",
            "Tables can contain up to 10,000 cells in total, including headers and empty cells.",
          ),
        );
        return;
      }
      setError(
        word
          ? tr(
              "Word 文書を準備できませんでした。原稿は変更していません。",
              "Could not prepare the Word document. Your Markdown is unchanged.",
            )
          : pdf
            ? tr(
                "PDF を準備できませんでした。原稿は変更していません。",
                "Could not prepare the PDF. Your Markdown is unchanged.",
              )
            : tr(
                "HTML を準備できませんでした。原稿は変更していません。",
                "Could not prepare the HTML. Your Markdown is unchanged.",
              ),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className={editorAction}
        disabled={waiting}
        onClick={() => {
          if (
            !editing.current?.getModel() ||
            editing.current.getDomNode()?.closest("[data-editor-composing]")
          )
            return;
          dismiss?.();
          setError("");
          setOpen(true);
        }}
      >
        {title}
      </button>
      {open &&
        createPortal(
          <Modal title={title} close={close}>
            <section className="dialog relative grid max-h-[90dvh]! overflow-auto w-[min(28rem,calc(100vw-1.5rem))]! min-w-0 grid-cols-1 gap-3 p-4! text-sm">
              <h2 className="m-0 text-base font-semibold">{title}</h2>
              <strong className="wrap-anywhere">{name}</strong>
              <p className="m-0">
                {word
                  ? tr(
                      "未保存の編集を含めて、Word で編集できる文書を作ります。元の Markdown は保存しません。",
                      "Create an editable Word document with unsaved edits. The Markdown file stays unchanged.",
                    )
                  : pdf
                    ? tr(
                        "未保存の編集を含めて、A4 サイズの PDF を作ります。表は8列ごとに分けます。元の Markdown は保存しません。",
                        "Create an A4 PDF with unsaved edits. Wide tables are split into groups of eight columns. The Markdown file stays unchanged.",
                      )
                    : tr(
                        "未保存の編集を含めて、ブラウザーで開けるファイルを作ります。元の Markdown は保存しません。",
                        "Include unsaved edits in a file you can open in a browser. The Markdown file stays unchanged.",
                      )}
              </p>
              <p className="m-0 text-xs text-[#bccdc4]">
                {tr(
                  "画像は代替テキスト、リンクは表示名、Mermaid の図はコード、埋め込み HTML は文字として表示します。",
                  "Images become alt text, links become labels, Mermaid diagrams appear as code, and embedded HTML appears as text.",
                )}
              </p>
              {error && (
                <p role="alert" className="m-0 text-[#ffaaa2]">
                  {error}
                </p>
              )}
              <footer className="flex flex-wrap justify-end gap-2">
                <button type="button" disabled={busy} onClick={close}>
                  {tr("キャンセル", "Cancel")}
                </button>
                <button
                  type="button"
                  data-dialog-initial-focus
                  className="primary"
                  disabled={waiting}
                  aria-disabled={busy || waiting}
                  onClick={() => void download()}
                >
                  {busy
                    ? tr("準備中…", "Preparing…")
                    : tr("ダウンロード", "Download")}
                </button>
              </footer>
            </section>
          </Modal>,
          document.body,
        )}
    </>
  );
}
