import { useId, useLayoutEffect, useRef, useState } from "react";
import { ja, tr } from "../../shared/ja.ts";
import { importWordCommand } from "../settings/keyboard.ts";
import { importWord, WordImportError } from "./importWord.ts";

const fieldClass =
  "mt-1 block w-full min-w-0 rounded border border-grove-line bg-[#101412] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-grove-green";
// Keep the URL alive until Chromium has accepted the download.
const downloadLifetimeMs = 1000;

function downloadMarkdown(markdown: string, fileName: string) {
  const name = fileName
    .replace(/\.docx$/i, "")
    .replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, "_")
    .trim();
  const url = URL.createObjectURL(
    new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
  );
  setTimeout(() => URL.revokeObjectURL(url), downloadLifetimeMs);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name || "document"}.md`;
  link.click();
}

const errors = {
  hidden: tr(
    "隠し文字の設定があるため変換を止めました。Word で非表示の内容を確認し、共有する部分だけを新しい文書にコピーしてください。",
    "Conversion stopped because the document contains hidden text settings. Review hidden content in Word and copy only the text you want to share into a new document.",
  ),
  extension: tr(
    "Word で .docx 形式で保存してから選び直してください。",
    "Save the file in Word as .docx, then select it again.",
  ),
  size: tr(
    "8 MiB 以下の .docx ファイルを選んでください。",
    "Select a .docx file of 8 MiB or less.",
  ),
  invalid: tr(
    "このファイルを変換できませんでした。Word で開いて .docx として保存し直してください。",
    "This file could not be converted. Open it in Word and save it again as .docx.",
  ),
  timeout: tr(
    "変換に時間がかかりすぎました。もう一度選ぶか、Word で文書を分けてください。",
    "Conversion timed out. Select the file again or split the document in Word.",
  ),
  complex: tr(
    "文書の内容が変換の上限を超えました。Word で必要な範囲を別の .docx ファイルに保存して選んでください。",
    "The document exceeded the conversion limits. Save the part you need to a separate .docx file in Word and select it.",
  ),
  empty: tr(
    "変換できる本文が見つかりませんでした。Word で本文を確認してください。",
    "No convertible body text was found. Check the document body in Word.",
  ),
  other: tr(
    "変換できませんでした。ファイルを選び直してください。",
    "Conversion failed. Select the file again to retry.",
  ),
} satisfies Record<WordImportError["code"] | "extension" | "other", string>;

type Conversion = { fileName: string } & (
  | { state: "loading" }
  | { state: "complete"; markdown: string; warnings: boolean }
  | { state: "failed"; message: string }
);

export function WordImportPanel({ close }: { close: () => void }) {
  const instruction = useId();
  const [conversion, setConversion] = useState<Conversion>();
  const [downloadFailed, setDownloadFailed] = useState(false);
  const pending = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => () => pending.current?.abort(), []);

  async function convert(file: File) {
    pending.current?.abort();
    setDownloadFailed(false);
    if (!/\.docx$/i.test(file.name)) {
      setConversion({
        state: "failed",
        fileName: file.name,
        message: errors.extension,
      });
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setConversion({ state: "loading", fileName: file.name });
    try {
      const output = await importWord(file, controller.signal);
      if (!controller.signal.aborted) {
        setConversion({
          state: "complete",
          ...output,
          fileName: file.name,
        });
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setConversion({
          state: "failed",
          fileName: file.name,
          message:
            errors[error instanceof WordImportError ? error.code : "other"],
        });
      }
    } finally {
      if (pending.current === controller) pending.current = undefined;
    }
  }

  const result = conversion?.state === "complete" ? conversion : undefined;

  return (
    <section className="palette w-[min(660px,calc(100vw-1rem))] min-w-0">
      <h3 className="m-0 border-b border-grove-line px-4 py-3 text-sm font-medium">
        {ja(importWordCommand)}
      </h3>
      <div className="grid min-w-0 gap-3 p-4 text-sm">
        <p id={instruction} className="m-0 text-grove-dim">
          {tr(
            "8 MiB 以下の .docx ファイルを 1 件選んでください。",
            "Select one .docx file of 8 MiB or less.",
          )}
        </p>
        <label className="relative w-fit cursor-pointer rounded border border-grove-line bg-grove-sel px-3 py-1.5 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-grove-green">
          {tr("Word ファイルを選択…", "Choose Word file…")}
          <input
            type="file"
            accept=".docx"
            data-dialog-initial-focus
            aria-describedby={instruction}
            aria-label={tr("Word ファイル", "Word file")}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (!file) return;
              event.currentTarget.value = "";
              void convert(file);
            }}
          />
        </label>
        <output
          className={
            conversion && conversion.state !== "failed"
              ? "wrap-anywhere"
              : "sr-only"
          }
        >
          {conversion && conversion.state !== "failed" && (
            <>
              <bdi>{conversion.fileName}</bdi>
              {conversion.state === "loading" &&
                tr(" を変換中…", " is being converted…")}
              {conversion.state === "complete" &&
                tr(" の変換が完了しました。", " was converted.")}
              {result?.warnings && (
                <span className="block text-grove-dim">
                  {tr(
                    "一部の内容を省略または簡略化しました。",
                    "Some content was omitted or simplified.",
                  )}
                </span>
              )}
            </>
          )}
        </output>
        {conversion?.state === "failed" && (
          <p className="m-0 wrap-anywhere" role="alert">
            <bdi>{conversion.fileName}</bdi> {conversion.message}
          </p>
        )}
        {result && (
          <label className="min-w-0">
            {tr("変換結果（Markdown）", "Conversion result (Markdown)")}
            <textarea
              className={fieldClass + " max-h-[40vh] resize-y p-2 font-mono"}
              rows={10}
              readOnly
              spellCheck={false}
              value={result.markdown}
            />
          </label>
        )}
        <p className="m-0 text-grove-dim">
          {tr(
            "変換対象は本文です。リンクは表示名、画像は説明文があればその文章を残します。装飾、コメント、変更履歴などが失われる場合があるので、ダウンロード前に元の Word 文書と照合してください。",
            "Conversion covers the document body. Links become their display text, and images become their descriptions when available. Formatting, comments, revision history, and similar details may be lost. Compare the result with the original Word document before downloading.",
          )}
        </p>
        <div className="flex flex-wrap gap-2">
          {result && (
            <button
              type="button"
              className="primary"
              onClick={() => {
                try {
                  downloadMarkdown(result.markdown, result.fileName);
                  setDownloadFailed(false);
                } catch {
                  setDownloadFailed(true);
                }
              }}
            >
              {tr("Markdown をダウンロード", "Download Markdown")}
            </button>
          )}
          <button type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </div>
        {downloadFailed && (
          <p className="m-0 wrap-anywhere" role="alert">
            {tr(
              "ダウンロードを開始できませんでした。もう一度ダウンロードしてください。",
              "Could not start the download. Try downloading again.",
            )}
          </p>
        )}
      </div>
    </section>
  );
}
