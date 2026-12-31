import { Range, type editor } from "monaco-editor/editor/editor.api.js";
import { useLayoutEffect, useState, type RefObject } from "react";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";
import { applyEditorEdits } from "./applyEditorEdits.ts";
import type { MarkdownEditSource } from "./markdownEditSource.ts";
import ListWorker from "./markdownList.worker.ts?worker";
import type { ListRequest, ListReply } from "./markdownList.worker.ts";

// Use the same source limit as the contents editor. Stop a stalled parse before it can block further previews.
const maxDocumentLength = 512 * 1024;
const previewTimeoutMs = 3000;
const previewRows = 50;

function problem(code: string) {
  switch (code) {
    case "position":
      return tr(
        "最上位の番号付きリストで、番号のある行にカーソルを置いてください。",
        "Place the cursor on a numbered line of a top-level list.",
      );
    case "range":
      return tr(
        "最初から最後までの番号を0〜999999999に収めてください。",
        "Keep every number between 0 and 999999999.",
      );
    case "table":
      return tr(
        "表の解析上限を超えました。表か文書を分けてください。",
        "Table parsing limit exceeded. Split the table or document and try again.",
      );
    case "limit":
      return tr(
        "文書を524,288 UTF-16 コード単位以内に分けてください。",
        "Split the document into sections of at most 524,288 UTF-16 code units.",
      );
    case "unavailable":
      return tr(
        "解析を実行できませんでした。リスト番号を開き直してください。",
        "Could not run the parser. Reopen list numbering.",
      );
    case "timeout":
      return tr(
        "解析を完了できませんでした。文書を分けてやり直してください。",
        "Could not finish parsing. Split the document and try again.",
      );
    default:
      return tr(
        "段落やリストの構造を保てません。リストの前の空行と字下げを確認してください。",
        "Cannot preserve list structure. Check indentation and the blank line before the list.",
      );
  }
}

function previewList(request: ListRequest, reply: (value: ListReply) => void) {
  let worker: Worker;
  try {
    worker = new ListWorker();
  } catch {
    reply({ issue: "unavailable" });
    return;
  }
  const timer = setTimeout(
    () => finish({ issue: "timeout" }),
    previewTimeoutMs,
  );
  function stop() {
    clearTimeout(timer);
    worker.onmessage = null;
    worker.onerror = null;
    worker.onmessageerror = null;
    worker.terminate();
  }
  function finish(result: ListReply) {
    stop();
    reply(result);
  }
  worker.onerror = worker.onmessageerror = () =>
    finish({ issue: "unavailable" });
  worker.onmessage = ({ data }: MessageEvent<ListReply>) => finish(data);
  try {
    worker.postMessage(request);
  } catch {
    finish({ issue: "unavailable" });
  }
  return stop;
}

export default function MarkdownListDialog({
  title,
  source,
  editing,
  available,
  close,
}: {
  title: string;
  source: MarkdownEditSource;
  editing: RefObject<editor.ICodeEditor | null>;
  available: boolean;
  close: () => void;
}) {
  const [style, setStyle] = useState<ListRequest["style"]>("sequential");
  const [start, setStart] = useState<string>();
  const [reply, setReply] = useState<ListReply>();
  const [error, setError] = useState("");
  const { text, line, model, version } = source;
  const issue =
    text.length > maxDocumentLength
      ? "limit"
      : start !== undefined && !/^\d{1,9}$/.test(start)
        ? "range"
        : undefined;
  const result = issue ? { issue } : reply;
  useLayoutEffect(() => {
    if (issue) return;
    return previewList(
      {
        text,
        line,
        style,
        start: start === undefined ? undefined : Number(start),
      },
      setReply,
    );
  }, [text, line, style, start, issue]);
  const plan = result && "plan" in result ? result.plan : undefined;
  const changes =
    plan?.items.filter((item) => item.before !== item.after) ?? [];
  function apply() {
    const pane = editing.current;
    if (
      !available ||
      !pane ||
      pane.getModel() !== model ||
      model.isDisposed() ||
      model.getVersionId() !== version ||
      pane.getPosition()?.lineNumber !== line ||
      pane.inComposition ||
      model.getValue() !== text
    ) {
      setError(
        tr(
          "編集位置か本文が変わりました。リスト番号を開き直してください。",
          "The selection or document changed. Reopen list numbering.",
        ),
      );
      return;
    }
    const edits = changes.map(({ line, before, after }) => {
      let from = 0;
      while (from < before.length && before[from] === after[from]) from++;
      let end = before.length,
        next = after.length;
      while (end > from && next > from && before[end - 1] === after[next - 1]) {
        end--;
        next--;
      }
      return {
        range: new Range(line, from + 1, line, end + 1),
        text: after.slice(from, next),
      };
    });
    if (
      !edits.length ||
      !applyEditorEdits(pane, model, "markdown-list", edits)
    ) {
      setError(
        tr(
          "リスト番号を反映できませんでした。",
          "Could not apply list numbering.",
        ),
      );
      return;
    }
    close();
  }
  return (
    <Modal title={title} close={close}>
      <section className="dialog relative grid w-[min(640px,calc(100vw-1.5rem))]! min-w-0 gap-3 text-sm">
        <header>
          <h3 className="mb-1!">{title}</h3>
          <p className="m-0 wrap-anywhere">
            {source.path} · {tr(`${line} 行目のリスト`, `List at line ${line}`)}
          </p>
        </header>
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2">
            {tr("開始番号", "Start at")}
            <input
              className="m-0! w-28!"
              inputMode="numeric"
              readOnly={start === undefined && !result}
              value={start ?? plan?.start ?? ""}
              onChange={(e) => {
                setStart(e.currentTarget.value);
                setReply(undefined);
              }}
            />
          </label>
          {(["sequential", "repeat"] as const).map((mode) => (
            <label
              key={mode}
              className="flex items-center gap-1 whitespace-nowrap"
            >
              <input
                type="radio"
                className="m-0! size-4! accent-emerald-400"
                name="numbering"
                checked={style === mode}
                onChange={() => {
                  if (start === undefined && plan) setStart(String(plan.start));
                  setStyle(mode);
                  setReply(undefined);
                }}
              />
              {mode === "sequential"
                ? tr("連番", "Sequential")
                : tr("同じ番号", "Repeat")}
            </label>
          ))}
        </div>
        {!result ? (
          <output>{tr("解析中", "Analyzing")}</output>
        ) : "issue" in result ? (
          <p role="alert">{problem(result.issue)}</p>
        ) : (
          <>
            <output>
              {changes.length
                ? tr(
                    `${changes.length} 行を変更`,
                    `Lines to change: ${changes.length}`,
                  )
                : tr("番号は揃っています。", "Numbering is up to date.")}
            </output>
            {changes.length > 0 && (
              <div className="max-h-[40vh] overflow-auto rounded border border-white/15 bg-black/25 p-2 font-mono text-xs">
                {changes.slice(0, previewRows).map((item) => (
                  <div
                    key={item.line}
                    className="grid grid-cols-[3rem_1fr] gap-1 py-1"
                  >
                    <span className="text-neutral-400">{item.line}</span>
                    <div className="min-w-0 whitespace-pre-wrap wrap-anywhere">
                      <del className="block text-red-200">{item.before}</del>
                      <ins className="block text-emerald-200 no-underline">
                        {item.after}
                      </ins>
                    </div>
                  </div>
                ))}
                {changes.length > previewRows && (
                  <p>
                    {tr(
                      "先頭50行のみ表示しています。",
                      "Showing the first 50 changed lines.",
                    )}
                  </p>
                )}
              </div>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <footer className="flex justify-end gap-2">
          <button type="button" onClick={close}>
            {tr("キャンセル", "Cancel")}
          </button>
          <button
            type="button"
            className="primary"
            disabled={!available || !changes.length || !!error}
            onClick={apply}
          >
            {tr("反映", "Apply")}
          </button>
        </footer>
      </section>
    </Modal>
  );
}
