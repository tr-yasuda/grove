import { editor, Range, Selection } from "monaco-editor/editor/editor.api.js";
import { useState, useLayoutEffect } from "react";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";
import { applyEditorEdits, MAX_TRACKED_EDITS } from "./applyEditorEdits.ts";
import {
  useMarkdownCursorAction,
  type CursorDialogProps,
} from "./useMarkdownCursorAction.tsx";
import FillWorker from "./markdownFill.worker.ts?worker";
import type { FillRequest, FillReply } from "./markdownFill.worker.ts";

const title = tr("Markdown の段落を折り返す", "Fill Markdown paragraph");
const outside = tr(
  "文書直下の本文にカーソルを1つ置いてください。前後の書式が変わる段落は折り返せません。",
  "Place one cursor in a top-level paragraph. Surrounding formatting must stay intact.",
);
const stale = tr(
  "原稿かカーソル位置が変わりました。ダイアログを開き直してください。",
  "The document or cursor changed. Reopen the dialog.",
);
// 他の書式操作と同じ時間で解析を止め、大きな原稿でも編集に戻れるようにする。
const previewTimeoutMs = 3000;

export function useMarkdownFill(
  session: string,
  path: string,
  available: boolean,
  editing: CursorDialogProps["editing"],
) {
  return useMarkdownCursorAction(session, path, available, editing, {
    id: "grove.markdown.fill",
    title,
    outside,
    Dialog: FillDialog,
  });
}

function preview(request: FillRequest, receive: (reply: FillReply) => void) {
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function stop() {
    clearTimeout(timer);
    if (!worker) return;
    worker.onmessage = null;
    worker.onerror = worker.onmessageerror = null;
    worker.terminate();
    worker = undefined;
  }
  function fail() {
    stop();
    receive({ issue: "limit" });
  }
  try {
    worker = new FillWorker();
    worker.onmessage = ({ data }: MessageEvent<FillReply>) => {
      stop();
      receive(data);
    };
    worker.onerror = worker.onmessageerror = fail;
    timer = setTimeout(fail, previewTimeoutMs);
    worker.postMessage(request);
  } catch {
    fail();
  }
  return stop;
}

function FillDialog({ editing, target, close }: CursorDialogProps) {
  const { model, version, selection } = target;
  const line = selection.startLineNumber;
  const [text] = useState(() =>
    target.issue ? "" : model.getValue(editor.EndOfLinePreference.LF),
  );
  const [tabSize] = useState(() =>
    target.issue ? 4 : model.getOptions().tabSize,
  );
  const [width, setWidth] = useState("80");
  const [reply, setReply] = useState<FillReply>();
  const [error, setError] = useState("");
  const valid =
    /^\d{2,3}$/.test(width) && Number(width) >= 10 && Number(width) <= 240;
  useLayoutEffect(() => {
    if (target.issue || !valid) return;
    return preview({ text, line, width: Number(width), tabSize }, setReply);
  }, [text, line, width, valid, target.issue, tabSize]);
  const plan = reply && "plan" in reply ? reply.plan : undefined;
  const message =
    target.issue ||
    error ||
    (!valid
      ? tr(
          "10〜240 の整数を指定してください。",
          "Enter a whole number from 10 to 240.",
        )
      : reply && "issue" in reply
        ? reply.issue === "limit"
          ? tr(
              "解析できません。原稿を短くして開き直してください。",
              "Could not parse this document. Shorten it and reopen the dialog.",
            )
          : outside
        : "");
  function apply() {
    const pane = editing.current;
    if (
      !plan ||
      !pane ||
      pane.getModel() !== model ||
      model.isDisposed() ||
      model.getVersionId() !== version ||
      model.getOptions().tabSize !== tabSize ||
      pane.inComposition ||
      pane.getDomNode()?.closest("[data-editor-composing]") ||
      pane.getOption(editor.EditorOption.readOnly) ||
      pane.getSelections()?.length !== 1 ||
      !pane.getSelection()?.equalsSelection(selection) ||
      !Number.isInteger(plan.first) ||
      !Number.isInteger(plan.last) ||
      plan.first < 1 ||
      plan.last > model.getLineCount() ||
      plan.first > line ||
      plan.last < line
    ) {
      setError(stale);
      return;
    }
    const range = new Range(
      plan.first,
      1,
      plan.last,
      model.getLineMaxColumn(plan.last),
    );
    if (
      model.getValueInRange(range, editor.EndOfLinePreference.LF) !==
        plan.before ||
      plan.before.replaceAll("\n", " ") !== plan.after.replaceAll("\n", " ")
    ) {
      setError(stale);
      return;
    }
    const edits: editor.IIdentifiedSingleEditOperation[] = [];
    let sourceLine = plan.first;
    let sourceColumn = 1;
    for (let i = 0; i < plan.before.length; i++) {
      const newline = plan.before[i] === "\n";
      const nextLine = newline ? sourceLine + 1 : sourceLine;
      const nextColumn = newline ? 1 : sourceColumn + 1;
      if (plan.before[i] !== plan.after[i]) {
        if (edits.length === MAX_TRACKED_EDITS) {
          setError(
            tr(
              `変更箇所が多すぎます。幅を調整して${MAX_TRACKED_EDITS}か所以内にしてください。`,
              `Adjust the width to change at most ${MAX_TRACKED_EDITS} positions.`,
            ),
          );
          return;
        }
        edits.push({
          range: new Range(sourceLine, sourceColumn, nextLine, nextColumn),
          text: plan.after[i],
        });
      }
      sourceLine = nextLine;
      sourceColumn = nextColumn;
    }
    // 空白と LF の置換だけなので、LF にそろえた段落内の文字位置は変わらない。
    const offset = model.getValueInRange(
      new Range(plan.first, 1, line, selection.startColumn),
      editor.EndOfLinePreference.LF,
    ).length;
    const prefix = plan.after.slice(0, offset);
    const row = plan.first + prefix.split("\n").length - 1;
    const column = offset - prefix.lastIndexOf("\n");
    if (
      !applyEditorEdits(pane, model, "markdown-fill", edits, [
        new Selection(row, column, row, column),
      ])
    ) {
      setError(
        tr("段落を変更できませんでした。", "Could not edit this paragraph."),
      );
      return;
    }
    close();
  }
  return (
    <Modal title={title} close={close}>
      <section className="dialog grid min-w-0 w-[min(600px,calc(100vw-1.5rem))]! gap-3 text-sm">
        <h3 className="m-0!">{title}</h3>
        {!target.issue && (
          <>
            <label className="flex items-center gap-3">
              {tr("折り返し幅", "Wrap at column")}
              <input
                type="number"
                min={10}
                max={240}
                value={width}
                className="w-24!"
                onChange={(e) => {
                  setReply(undefined);
                  setError("");
                  setWidth(e.target.value);
                }}
              />
            </label>
            <p className="m-0 text-xs">
              {tr(
                "全角は2桁が目安です。空白のない長文やリンクは途中で切らず、幅を超える場合があります。",
                "Wide characters count as two columns. Links and words without spaces may exceed the width.",
              )}
            </p>
          </>
        )}
        {message ? (
          <p role="alert">{message}</p>
        ) : !plan ? (
          <output>{tr("段落を確認中", "Checking paragraph")}</output>
        ) : plan.before === plan.after ? (
          <output>
            {tr(
              "この幅で変更できる改行はありません。",
              "No line breaks to change at this width.",
            )}
          </output>
        ) : (
          <>
            <output>
              {plan.first === plan.last
                ? tr(
                    `${plan.first} 行目の変更後`,
                    `Line ${plan.first} after wrapping`,
                  )
                : tr(
                    `${plan.first}〜${plan.last} 行目の変更後`,
                    `Lines ${plan.first}–${plan.last} after wrapping`,
                  )}
            </output>
            <pre
              style={{ tabSize }}
              className="m-0 max-h-[35vh] overflow-auto rounded bg-black/25 p-2 whitespace-pre"
            >
              {plan.after}
            </pre>
          </>
        )}
        <footer className="flex justify-end gap-2">
          <button type="button" onClick={close}>
            {tr("キャンセル", "Cancel")}
          </button>
          <button
            type="button"
            className="primary"
            disabled={!!message || !plan || plan.before === plan.after}
            onClick={apply}
          >
            {tr("反映", "Apply")}
          </button>
        </footer>
      </section>
    </Modal>
  );
}
