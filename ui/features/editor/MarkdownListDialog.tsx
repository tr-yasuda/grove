import {
  Range,
  Selection,
  SelectionDirection,
  editor,
} from "monaco-editor/editor/editor.api.js";
import { useLayoutEffect, useState, type RefObject } from "react";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";
import { applyEditorEdits } from "./applyEditorEdits.ts";
import type { MarkdownEditSource } from "./markdownEditSource.ts";
import ListWorker from "./markdownList.worker.ts?worker";
import type { ListFormat } from "./markdownListFormat.ts";
import type { ListRequest, ListReply } from "./markdownList.worker.ts";

// Use the same source limit as the contents editor. Stop a stalled parse before it can block further previews.
const maxDocumentLength = 512 * 1024;
const previewTimeoutMs = 3000;
const previewRows = 50;

function problem(code: string) {
  switch (code) {
    case "selection":
      return tr("選択範囲を1か所にしてください。", "Use a single selection.");
    case "metadata":
      return tr(
        "文書の先頭にある設定を除いて選択してください。",
        "Select lines outside the document metadata.",
      );
    case "html":
      return tr(
        "行内で閉じた単純な装飾以外の HTML があるか、周囲の HTML の表示が変わるため変換できません。",
        "Use only simple HTML formatting closed on the same line. Surrounding HTML must keep its structure.",
      );
    case "format":
      return tr(
        "空行で区切った本文の段落か、子項目を含むリスト全体を選んでください。前後の段落や書式が変わるときは反映できません。",
        "Select a paragraph separated by blank lines or a whole list including its children. Surrounding paragraphs and formatting must stay intact.",
      );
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
        "解析を実行できませんでした。ダイアログを開き直してください。",
        "Could not run the parser. Reopen this dialog.",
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
  const [style, setStyle] = useState<"sequential" | "repeat">("sequential");
  const [format, setFormat] = useState<ListFormat>("bullet");
  const [start, setStart] = useState<string>();
  const [reply, setReply] = useState<ListReply>();
  const [error, setError] = useState("");
  const { text, line, model, version } = source;
  const selection =
    source.listSelection === "multiple" ? undefined : source.listSelection;
  const first = selection?.startLineNumber ?? line;
  const last = selection
    ? Math.max(
        first,
        selection.endLineNumber - Number(selection.endColumn === 1),
      )
    : line;
  const issue =
    source.listSelection === "multiple"
      ? "selection"
      : text.length > maxDocumentLength
        ? "limit"
        : start !== undefined && !/^\d{1,9}$/.test(start)
          ? "range"
          : undefined;
  const result = issue ? { issue } : reply;
  useLayoutEffect(() => {
    if (issue) return;
    return previewList(
      selection
        ? { text, line: first, last, format }
        : {
            text,
            line,
            style,
            start: start === undefined ? undefined : Number(start),
          },
      setReply,
    );
  }, [text, line, style, start, issue, selection, first, last, format]);
  const plan = result && "plan" in result ? result.plan : undefined;
  const changes =
    plan?.items.filter((item) => item.before !== item.after) ?? [];
  const originalStart =
    plan && "start" in plan && typeof plan.start === "number"
      ? plan.start
      : undefined;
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
      pane.getOption(editor.EditorOption.readOnly) ||
      pane.getDomNode()?.closest("[data-editor-composing]") ||
      (selection &&
        (pane.getSelections()?.length !== 1 ||
          !pane.getSelection()?.equalsSelection(selection))) ||
      model.getValue() !== text
    ) {
      setError(
        tr(
          "編集位置か本文が変わりました。ダイアログを開き直してください。",
          "The selection or document changed. Reopen this dialog.",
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
    let selections: Selection[] | undefined;
    if (selection && plan) {
      const endColumn = (plan.items.at(-1)?.after.length ?? 0) + 1;
      selections = [
        selection.getDirection() === SelectionDirection.RTL
          ? new Selection(last, endColumn, first, 1)
          : new Selection(first, 1, last, endColumn),
      ];
    }
    if (
      !edits.length ||
      !applyEditorEdits(pane, model, "markdown-list", edits, selections)
    ) {
      setError(
        tr(
          "リストの変更を反映できませんでした。",
          "Could not apply the list changes.",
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
            {source.path}{" "}
            {issue !== "selection" && (
              <>
                {" "}
                ·{" "}
                {selection
                  ? tr(`${first}〜${last} 行目`, `Lines ${first}–${last}`)
                  : tr(`${line} 行目のリスト`, `List at line ${line}`)}
              </>
            )}
          </p>
        </header>
        {issue !== "selection" && (
          <div className="flex flex-wrap items-center gap-4">
            {selection ? (
              (
                [
                  ["bullet", tr("箇条書き", "Bulleted list")],
                  ["ordered", tr("番号付きリスト", "Numbered list")],
                  ["task", tr("チェックリスト", "Checklist")],
                ] as const
              ).map(([value, label]) => (
                <label
                  key={value}
                  className="flex items-center gap-1 whitespace-nowrap"
                >
                  <input
                    type="radio"
                    className="m-0! size-4! accent-emerald-400"
                    name="listFormat"
                    checked={format === value}
                    onChange={() => {
                      setFormat(value);
                      setReply(undefined);
                    }}
                  />
                  {label}
                </label>
              ))
            ) : (
              <>
                <label className="flex items-center gap-2">
                  {tr("開始番号", "Start at")}
                  <input
                    className="m-0! w-28!"
                    inputMode="numeric"
                    readOnly={start === undefined && !result}
                    value={start ?? originalStart ?? ""}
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
                        if (start === undefined && originalStart !== undefined)
                          setStart(String(originalStart));
                        setStyle(mode);
                        setReply(undefined);
                      }}
                    />
                    {mode === "sequential"
                      ? tr("連番", "Sequential")
                      : tr("同じ番号", "Repeat")}
                  </label>
                ))}
              </>
            )}
          </div>
        )}
        {!result ? (
          <output>{tr("解析中", "Analyzing")}</output>
        ) : "issue" in result ? (
          <p role="alert">
            {problem(
              selection &&
                (result.issue === "structure" || result.issue === "position")
                ? "format"
                : result.issue,
            )}
          </p>
        ) : (
          <>
            <output>
              {changes.length
                ? tr(
                    `${changes.length} 行を変更`,
                    `Lines to change: ${changes.length}`,
                  )
                : selection
                  ? tr(
                      "既にこの形式です。チェック状態は保持されます。",
                      "Already in this format. Checkbox states are preserved.",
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
          {issue !== "selection" && (
            <button
              type="button"
              className="primary"
              disabled={!available || !changes.length || !!error}
              onClick={apply}
            >
              {tr("反映", "Apply")}
            </button>
          )}
        </footer>
      </section>
    </Modal>
  );
}
