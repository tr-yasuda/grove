import { useState } from "react";
import type { WorktreeComparison } from "../../../src/modules/workspace/conflicts.ts";
import type { Session } from "../../../src/store.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { sessionContexts } from "./sessionContext.ts";
import { conflictStatus } from "./conflictStatus.ts";

const SHORT_REVISION_LENGTH = 8;
function Paths({
  title,
  summary,
}: {
  title: string;
  summary: WorktreeComparison["overlap"];
}) {
  if (!summary.count) return null;
  return (
    <details>
      <summary>
        {title} · {summary.count}
      </summary>
      <ul className="max-h-36 overflow-auto pl-4">
        {summary.paths.map((path) => (
          <li
            key={path}
            className="font-mono whitespace-pre-wrap wrap-anywhere"
          >
            {path}
          </li>
        ))}
      </ul>
      {summary.paths.length < summary.count && (
        <small>
          {tr("先頭のみ表示", "Showing first entries only")} ·{" "}
          {summary.paths.length}/{summary.count}
        </small>
      )}
    </details>
  );
}

function Prediction({ result }: { result: WorktreeComparison }) {
  const { merge, overlap, first, second, base } = result;
  const label = {
    conflict: tr("コミット間に競合あり", "Commits conflict"),
    unknown: tr(
      "コミット間の競合は判定できません。Git の対応状況を確認してください。",
      "Can't predict merge conflicts. Check your Git version.",
    ),
    overlap: tr(
      "コミット間の競合なし。同じパスに変更あり",
      "Commits merge cleanly. Paths overlap.",
    ),
    separate: tr(
      "コミット間の競合なし。変更パスの重複なし",
      "Commits merge cleanly. No overlapping paths.",
    ),
  }[conflictStatus(merge.status, overlap.count > 0)];
  return (
    <div className="mt-2 wrap-anywhere">
      <output className={merge.status === "clean" ? "" : "text-[#f4d5a1]"}>
        {label}
      </output>
      <div
        className="my-1 font-mono text-xs"
        title={[first, second, base].join(" · ")}
      >
        {first.slice(0, SHORT_REVISION_LENGTH)} ↔{" "}
        {second.slice(0, SHORT_REVISION_LENGTH)} · {tr("共通祖先", "Base")}{" "}
        {base.slice(0, SHORT_REVISION_LENGTH)}
      </div>
      <Paths
        title={tr("Git が競合を報告したパス", "Conflict paths reported by Git")}
        summary={merge}
      />
      <Paths
        title={tr(
          "未コミットを含む共通パス",
          "Shared paths including local changes",
        )}
        summary={overlap}
      />
    </div>
  );
}

export function ConflictPreview({ sessions }: { sessions: Session[] }) {
  const [expanded, setExpanded] = useState(false);
  const [leftId, setLeftId] = useState("");
  const [rightId, setRightId] = useState("");
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<{
    pair: string;
    result?: WorktreeComparison;
  }>();
  const counts = new Map<string, number>();
  for (const session of sessions)
    counts.set(session.repo, (counts.get(session.repo) ?? 0) + 1);
  const candidates = sessions.filter(
    (session) => (counts.get(session.repo) ?? 0) > 1,
  );
  const left =
    candidates.find((session) => session.id === leftId) ?? candidates[0];
  if (!left) return null;
  const peers = candidates.filter(
    (session) => session.repo === left.repo && session.id !== left.id,
  );
  const right = peers.find((session) => session.id === rightId) ?? peers[0];
  const pair = JSON.stringify([left.id, right.id]);
  const contexts = sessionContexts(candidates);
  const option = (session: Session) => (
    <option key={session.id} value={session.id}>
      {[session.name, contexts.get(session.id)].filter(Boolean).join(" · ")}
    </option>
  );
  async function compare() {
    if (busy) return;
    setBusy(true);
    setReport(undefined);
    try {
      setReport({
        pair,
        result: await call("compareWorktrees", left.id, right.id),
      });
    } catch {
      setReport({ pair });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mb-3 rounded bg-[#111713] p-2 text-xs">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {tr("作業ツリー間の競合を確認", "Check for worktree conflicts")}
      </button>
      {expanded && (
        <>
          <p>
            {tr(
              "Git で両方の HEAD を仮マージします。未コミットの変更はパスの重複のみ確認します。",
              "Git previews a merge of both HEADs. Local changes are checked for shared paths only.",
            )}
          </p>
          <div className="bar flex-wrap">
            <select
              className="min-w-0 max-w-full flex-1"
              aria-label={tr("比較元", "First worktree")}
              value={left.id}
              disabled={busy}
              onChange={(event) => {
                setLeftId(event.target.value);
                setRightId("");
                setReport(undefined);
              }}
            >
              {candidates.map(option)}
            </select>
            <select
              className="min-w-0 max-w-full flex-1"
              aria-label={tr("比較先", "Second worktree")}
              value={right.id}
              disabled={busy}
              onChange={(event) => {
                setRightId(event.target.value);
                setReport(undefined);
              }}
            >
              {peers.map(option)}
            </select>
            <button type="button" disabled={busy} onClick={compare}>
              {busy
                ? tr("比較中…", "Checking…")
                : tr("競合を確認", "Check conflicts")}
            </button>
          </div>
          {report?.pair === pair &&
            (report.result ? (
              <Prediction result={report.result} />
            ) : (
              <p role="alert">
                {tr(
                  "比較できません。作業先と共通祖先を確認してから再試行してください。",
                  "Couldn't compare. Check both worktrees and their common ancestor, then try again.",
                )}
              </p>
            ))}
        </>
      )}
    </div>
  );
}
