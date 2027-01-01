import { useLayoutEffect, useRef, useState } from "react";
import { editor, Range, Selection } from "monaco-editor/editor/editor.api.js";
import { tr } from "../../shared/ja.ts";
import { applyEditorEdits } from "./applyEditorEdits.ts";
import HeadingWorker from "./markdownHeadingLevel.worker.ts?worker";
import type {
  HeadingRequest,
  HeadingReply,
} from "./markdownHeadingLevel.worker.ts";

const stale = tr(
  "編集位置か本文が変わりました。書式を開き直してください。",
  "The document or selection changed. Reopen Format Markdown.",
);
const failed = tr(
  "解析できませんでした。もう一度選んでください。",
  "Could not check the paragraph. Choose the format again.",
);
// 他の Markdown 書式と同じ時間で解析を打ち切り、手入力に戻せるようにする。
const previewTimeoutMs = 3000;

export function MarkdownHeadingControl({
  selection,
  current,
  level,
  choose,
  close,
  disabled,
}: {
  selection: Selection;
  current: () => editor.IStandaloneCodeEditor | undefined;
  level: number | undefined;
  choose: (level: number | undefined) => void;
  close: () => void;
  disabled: boolean;
}) {
  const [reply, setReply] = useState<HeadingReply>();
  const [error, setError] = useState("");
  const first = selection.startLineNumber;
  const last = Math.max(
    first,
    selection.endLineNumber - Number(selection.endColumn === 1),
  );
  const cancel = useRef<() => void>(undefined);
  useLayoutEffect(() => () => cancel.current?.(), []);
  function preview(level: number | undefined) {
    cancel.current?.();
    setReply(undefined);
    setError("");
    choose(level);
    if (level === undefined) return;
    const model = current()?.getModel();
    if (!model) {
      setError(stale);
      return;
    }
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function stop() {
      clearTimeout(timer);
      if (!worker) return;
      worker.onmessage = null;
      worker.onerror = worker.onmessageerror = null;
      worker.terminate();
      worker = undefined;
      cancel.current = undefined;
    }
    function fail() {
      choose(undefined);
      stop();
      setError(failed);
    }
    try {
      worker = new HeadingWorker();
      cancel.current = stop;
      worker.onmessage = ({ data }: MessageEvent<HeadingReply>) => {
        stop();
        setReply(data);
      };
      worker.onerror = worker.onmessageerror = fail;
      timer = setTimeout(fail, previewTimeoutMs);
      worker.postMessage({
        text: model.getValue(editor.EndOfLinePreference.LF),
        first,
        last,
        level,
      } satisfies HeadingRequest);
    } catch {
      fail();
    }
  }
  const plan = reply && "plan" in reply ? reply.plan : undefined;
  function apply() {
    const pane = current();
    const model = pane?.getModel();
    if (
      !plan ||
      !pane ||
      !model ||
      !Number.isInteger(plan.first) ||
      !Number.isInteger(plan.last) ||
      plan.first < 1 ||
      plan.last > model.getLineCount() ||
      plan.first > first ||
      plan.last < last ||
      plan.last - plan.first > 1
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
      !plan.after ||
      plan.after.includes("\r")
    ) {
      setError(stale);
      return;
    }
    const rows = plan.after.split("\n");
    const start = plan.first + Number(rows[0] === "");
    const end = rows.length - 1 - Number(rows.at(-1) === "");
    const selected = new Range(
      start,
      1,
      plan.first + end,
      rows[end].length + 1,
    );
    if (
      !applyEditorEdits(
        pane,
        model,
        "markdown-heading-level",
        [{ range, text: plan.after }],
        [Selection.fromRange(selected, selection.getDirection())],
      )
    ) {
      setError(stale);
      return;
    }
    close();
  }
  return (
    <div className="grid min-w-0 gap-2 border-t border-white/10 pt-3">
      <label className="flex items-center justify-between gap-2">
        {tr("段落の書式", "Paragraph style")}
        <select
          disabled={disabled}
          value={level ?? ""}
          onChange={(e) => {
            preview(e.target.value === "" ? undefined : Number(e.target.value));
          }}
        >
          <option value="">{tr("変更しない", "No change")}</option>
          <option value="0">{tr("本文", "Body text")}</option>
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <option value={n} key={n}>
              {tr(`見出し ${n}`, `Heading ${n}`)}
            </option>
          ))}
        </select>
      </label>
      {error ? (
        <p role="alert">{error}</p>
      ) : reply && "issue" in reply ? (
        <p role="alert">
          {reply.issue === "table"
            ? tr(
                "表が大きすぎるため解析できません。",
                "The table is too large to parse.",
              )
            : tr(
                "文書直下にある1行の段落か見出しを選んでください。前後の書式が変わる場合は反映できません。",
                "Choose a single-line paragraph or heading at the top level. Surrounding formatting must stay intact.",
              )}
        </p>
      ) : plan ? (
        <>
          <div className="max-h-32 overflow-auto rounded bg-black/25 p-2 font-mono whitespace-pre-wrap wrap-anywhere">
            <div className="text-xs text-zinc-400">
              {tr("変更前", "Before")}
            </div>
            <div className="text-red-200 line-through">{plan.before}</div>
            <div className="mt-2 text-xs text-zinc-400">
              {tr("変更後", "After")}
            </div>
            <div className="text-emerald-200">{plan.after}</div>
          </div>
          {plan.before === plan.after ? (
            <p>{tr("すでにこの書式です。", "Already in this style.")}</p>
          ) : (
            <>
              <p className="m-0 text-xs">
                {level === 0 || plan.previousLevel === 0
                  ? tr(
                      "同名の見出しを含め、リンク先が変わることがあります。リンクと目次は自動更新されません。",
                      "Links may break or point to a different heading with the same name. Links and the table of contents are not updated.",
                    )
                  : tr(
                      "既存の目次は「Markdown の目次」から更新してください。",
                      "Update the table of contents from Markdown table of contents.",
                    )}
              </p>
              <button
                type="button"
                className="primary justify-self-end"
                onClick={apply}
              >
                {tr("反映", "Apply")}
              </button>
            </>
          )}
        </>
      ) : level !== undefined ? (
        <output>{tr("段落を確認中", "Checking paragraph")}</output>
      ) : null}
    </div>
  );
}
