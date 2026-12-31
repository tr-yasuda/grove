import { type RefObject, useState } from "react";
import { createPortal } from "react-dom";
import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  TableCellLimitError,
  TableParsingLimitError,
} from "../preview/markdownTableLimit.ts";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";
import { useDismissFileActions } from "./FileActionBar.tsx";
import { editorAction } from "./editorStyles.ts";

// Parsing and sanitizing the entire document runs on the renderer thread.
const maxDocumentLength = 524288;
// Keep the URL alive until the browser has accepted the download request.
const downloadLifetimeMs = 1000;

function downloadHtml(html: string, name: string) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(
    new Blob([html], { type: "text/html;charset=utf-8" }),
  );
  setTimeout(() => URL.revokeObjectURL(url), downloadLifetimeMs);
  link.href = url;
  link.download = name;
  link.click();
}

export function MarkdownExport({
  path,
  editing,
  waiting,
}: {
  path: string;
  editing: RefObject<editor.ICodeEditor | null>;
  waiting: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dismiss = useDismissFileActions();
  const title = tr("HTML に書き出す", "Export to HTML");
  const base =
    path
      .split("/")
      .at(-1)
      ?.replace(/\.(md|markdown)$/i, "") || "document";
  const name = base.replace(/[\\:*?"<>|\p{Cc}\p{Cf}]/gu, "_") + ".html";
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
      const { markdownHtml } = await import("../preview/markdownHtml.ts");
      if (
        editing.current !== pane ||
        pane.getModel() !== model ||
        model.isDisposed() ||
        model.getVersionId() !== version
      ) {
        setError(
          tr(
            "本文が変わりました。内容を確認してからもう一度お試しください。",
            "The document changed. Review it and try again.",
          ),
        );
        return;
      }
      const html = markdownHtml(model.getValue(), base);
      downloadHtml(html, name);
      setOpen(false);
    } catch (error) {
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
        tr(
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
                {tr(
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
