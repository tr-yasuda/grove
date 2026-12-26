import { useEffect, useState } from "react";
import type { Point } from "../../../src/store.ts";
import type { Job } from "../../../src/modules/build/jobs.ts";
import { call } from "../../shared/bridge.ts";
import { clock } from "../../shared/common.tsx";
import { ja, tr } from "../../shared/ja.ts";
import { JobResultView } from "./JobResultView.tsx";
import {
  taskDefinitionChangedMessage,
  taskModuleTreeChangedMessage,
} from "./taskMessages.ts";

type Rows = Awaited<ReturnType<typeof call<"jobComparisons">>>;
type Props = {
  source: string;
  points: Point[];
  selected?: Job;
  disabled: boolean;
};
const SHORT_REVISION_LENGTH = 8;
// One read per second only while at least one side is running.
const RUNNING_REFRESH_MS = 1000;
function Results({ rows }: { rows: Rows }) {
  const [selected, setSelected] = useState("");
  const pairs = rows.filter((row) => row.side === 0);
  const active = pairs.find((row) => row.batch === selected) ?? pairs[0];
  if (!active) return null;
  return (
    <>
      <label>
        {tr("最近の比較", "Recent comparisons")}
        <select
          className="max-w-full"
          value={active.batch}
          onChange={(event) => setSelected(event.target.value)}
        >
          {pairs.map((pair) => (
            <option key={pair.batch} value={pair.batch}>
              {clock(pair.created)} ·{" "}
              {pair.result?.modulePath && `${pair.result.modulePath} · `}
              {pair.command} · {pair.target.slice(0, SHORT_REVISION_LENGTH)}
            </option>
          ))}
        </select>
      </label>
      <div className="grid grid-cols-2 gap-2 text-xs">
        {rows
          .filter((row) => row.batch === active.batch)
          .map((row) => (
            <section
              key={row.child}
              className="min-w-0 bg-[#111713] p-2 wrap-anywhere"
              aria-label={row.name}
            >
              <strong title={row.target}>{row.name}</strong>
              {row.result ? (
                <JobResultView result={row.result} session={row.child} />
              ) : (
                <output className="block">
                  {row.state === "completed"
                    ? tr("対象版を確認できません", "Can't verify this snapshot")
                    : ja(row.state)}
                </output>
              )}
              {row.output && (
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap wrap-anywhere">
                  {row.taskFailure === "taskModuleChanged"
                    ? taskDefinitionChangedMessage()
                    : row.taskFailure === "taskModuleTreeChanged"
                      ? taskModuleTreeChangedMessage()
                      : row.output}
                </pre>
              )}
            </section>
          ))}
      </div>
    </>
  );
}
function Comparison({ source, points, selected, disabled }: Props) {
  const seen = new Set<string>();
  const options = points.filter(
    (point) => !seen.has(point.rev) && seen.add(point.rev),
  );
  // Checkpoints can arrive after the panel opens. Only explicit choices
  // belong in state; the selects and the request share the current defaults.
  const [chosenBefore, setBefore] = useState("");
  const [chosenAfter, setAfter] = useState("");
  const before = seen.has(chosenBefore)
    ? chosenBefore
    : (options[1]?.rev ?? "");
  const after = seen.has(chosenAfter) ? chosenAfter : (options[0]?.rev ?? "");
  const [rows, setRows] = useState<Rows>();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const [readError, setReadError] = useState(false);
  const [version, refresh] = useState(0);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const results = await call("jobComparisons", source);
        if (!live) return;
        setRows(results);
        setReadError(false);
        if (results.some((row) => row.state === "running"))
          timer = setTimeout(load, RUNNING_REFRESH_MS);
      } catch {
        if (live) setReadError(true);
      }
    }
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [source, version]);
  const busy =
    pending ||
    disabled ||
    !rows ||
    readError ||
    rows.some((row) => row.state === "running");
  const list = options.map((point) => (
    <option key={point.rev} value={point.rev}>
      {ja(point.label)} · {clock(point.time)} ·{" "}
      {point.rev.slice(0, SHORT_REVISION_LENGTH)}
    </option>
  ));
  async function start() {
    if (busy || !selected || before === after || !before || !after) return;
    setPending(true);
    setFailure("");
    try {
      await call("compareJobs", source, before, after, selected.key);
    } catch (error) {
      setFailure(String(error));
    } finally {
      setPending(false);
      refresh((value) => value + 1);
    }
  }
  return (
    <div className="my-2 grid gap-2">
      {options.length < 2 ? (
        <p>
          {tr(
            "記録済みの異なる版が2つ必要です。",
            "Save two different snapshots first.",
          )}
        </p>
      ) : !selected ? (
        <p>
          {tr(
            "一覧から比較するタスクを選んでください。",
            "Pick a task from the list to compare.",
          )}
        </p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2">
            <label>
              A
              <select
                disabled={pending}
                className="block w-full"
                value={before}
                onChange={(event) => setBefore(event.target.value)}
              >
                {list}
              </select>
            </label>
            <label>
              B
              <select
                disabled={pending}
                className="block w-full"
                value={after}
                onChange={(event) => setAfter(event.target.value)}
              >
                {list}
              </select>
            </label>
          </div>
          <pre className="whitespace-pre-wrap wrap-anywhere">
            {selected.modulePath &&
              `${tr("作業先", "Working directory")} · ${selected.modulePath}\n`}
            {selected.command}
            {"\n"}
            {selected.script}
          </pre>
          <p>
            {tr(
              "未追跡ファイルを含む記録からローカルコミットと専用セッションを2つ作り、同じタスクをユーザー権限で各1回実行します。両方の版のフックとビルド定義を信頼できる場合だけ実行してください。無視された依存ファイルは複製されません。",
              "Creates two local commits and sessions from saved snapshots, including captured untracked files. Runs the same task once in each with your permissions. Trust both versions and their hooks before running. Ignored dependencies aren't copied.",
            )}
          </p>
          <button
            type="button"
            disabled={busy || !before || !after || before === after}
            onClick={start}
          >
            {pending
              ? tr("比較を準備中…", "Preparing…")
              : tr("2つの版で実行", "Run on both snapshots")}
          </button>
        </>
      )}
      {failure && (
        <div role="alert">
          {failure}{" "}
          {tr(
            "作成済みのセッションと実行状況を確認してください。",
            "Check the sessions and task status before trying again.",
          )}
        </div>
      )}
      {readError && (
        <div role="alert">
          {tr("比較結果を取得できません。", "Couldn't load results.")}
          <button type="button" onClick={() => refresh((value) => value + 1)}>
            {tr("再読み込み", "Reload")}
          </button>
        </div>
      )}
      {rows && <Results key={rows[0]?.batch} rows={rows} />}
    </div>
  );
}
export function CompareJobs(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <section className="mb-2">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {tr("2つの版で挙動を比較", "Compare two snapshots")}
      </button>
      {open && <Comparison {...props} />}
    </section>
  );
}
