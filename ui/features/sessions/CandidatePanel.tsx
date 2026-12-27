import { call } from "../../shared/bridge.ts";
import { useEffect, useState } from "react";
import type { Session } from "../../../src/store.ts";
import type { CandidateApi } from "../../../src/modules/candidates/api.ts";
import { ja, tr } from "../../shared/ja.ts";
import { sessionContexts } from "./sessionContext.ts";
import { clock } from "../../shared/common.tsx";

type Props = {
  sessions: Session[];
  open: (id: string) => void;
};
type Board = Awaited<ReturnType<CandidateApi["candidateBoard"]>>;
const SHORT_ID_LENGTH = 8;
function short(value: string) {
  return value.slice(0, SHORT_ID_LENGTH);
}

function Comparison({
  board,
  open,
  review,
  busy,
}: {
  board: Board;
  open: Props["open"];
  review: (candidate: string, tree: string) => void;
  busy: boolean;
}) {
  return (
    <div className="mt-2 wrap-anywhere">
      <p>
        {tr("共通の開始版", "Shared start")} ·{" "}
        <code title={board.batch.tree}>{short(board.batch.tree)}</code> ·{" "}
        {board.candidates.length}/{board.batch.total}
      </p>
      <pre className="max-h-20 overflow-auto whitespace-pre-wrap">
        {board.batch.prompt}
      </pre>
      {board.candidates.length !== board.batch.total && (
        <p role="alert">
          {tr(
            "作成は途中です。既存の候補と復旧記録を確認してください。",
            "Some candidates are missing. Check existing sessions and recovery records.",
          )}
        </p>
      )}
      <p>
        {tr(
          "候補とコマンド結果は取得時点の記録です。独立レビューは選択した版を別の作業ツリーにコピーし、共通依頼と差分を同じプロバイダーの新しいセッションに渡します。",
          "These are saved results. A separate review copies the recorded version to a new worktree and sends the shared task and diff instructions to a new session with the same provider.",
        )}
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        {board.candidates.map(
          ({
            session,
            job,
            current,
            changedFiles,
            reviewer,
            reviewed,
            canReview,
          }) => (
            <section
              key={session.id}
              className="min-w-0 rounded border border-solid border-[#39453e] p-2"
            >
              <strong>
                {session.name} · {ja(session.state)}
              </strong>
              <p>
                {current ? short(current) : tr("記録なし", "No checkpoint")} ·{" "}
                {changedFiles === undefined
                  ? tr("差分未確認", "Diff unavailable")
                  : tr("変更ファイル ", "Changed files ") + changedFiles}
              </p>
              {job ? (
                <div>
                  <code>{job.command}</code> · {ja(job.state)} ·{" "}
                  {short(job.revision)}
                  {job.revision !== current && (
                    <strong className="text-[#f4d5a1]">
                      {" "}
                      {tr("候補と別の版", "Different revision")}
                    </strong>
                  )}
                  {job.summary && (
                    <pre className="whitespace-pre-wrap">{job.summary}</pre>
                  )}
                </div>
              ) : (
                <p>{tr("コマンド実行記録なし", "No recorded command")}</p>
              )}
              {reviewer && reviewed && (
                <div>
                  <button type="button" onClick={() => open(reviewer.id)}>
                    {tr("レビューを開く", "Open review")} · {ja(reviewer.state)}{" "}
                    · {short(reviewed)}
                  </button>
                  {["ready", "interrupted", "failed"].includes(
                    reviewer.state,
                  ) && (
                    <p>
                      {tr(
                        "レビューは未完了です。レビューを開き、送信履歴を確認してから手動で再依頼してください。",
                        "Review unfinished. Open the review and check its history before retrying manually.",
                      )}
                    </p>
                  )}
                  {reviewed !== current && (
                    <strong className="text-[#f4d5a1]">
                      {tr(
                        "以前の版へのレビュー",
                        "Review of an older revision",
                      )}
                    </strong>
                  )}
                </div>
              )}
              <div className="mt-1 flex flex-wrap gap-1">
                <button
                  type="button"
                  disabled={!canReview || busy || changedFiles === undefined}
                  onClick={() => {
                    if (current) review(session.id, current);
                  }}
                >
                  {tr("独立レビューを開始", "Start separate review")}
                </button>
                <button type="button" onClick={() => open(session.id)}>
                  {tr("候補を開く", "Open candidate")}
                </button>
              </div>
            </section>
          ),
        )}
      </div>
      <p>
        {tr(
          "採用する候補を開き、差分を確認して作業を続けてください。自動マージや他の候補の削除は行いません。",
          "Open the candidate you want to use and review its diff. Grove keeps all branches and does not merge them automatically.",
        )}
      </p>
    </div>
  );
}

function SourcePanel({
  source,
  open,
}: {
  source: Session;
  open: Props["open"];
}) {
  const [index, setIndex] =
    useState<Awaited<ReturnType<CandidateApi["candidateIndex"]>>>();
  const [indexFailed, setIndexFailed] = useState(false);
  const [tree, setTree] = useState("");
  const [prompt, setPrompt] = useState("");
  const [count, setCount] = useState(2);
  const [batch, setBatch] = useState("");
  const [board, setBoard] = useState<Board>();
  const [busy, setBusy] = useState(false);
  const [operationFailed, setOperationFailed] = useState(false);
  const [boardFailed, setBoardFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    void call("candidateIndex", source.id)
      .then((data) => {
        if (active) {
          setIndex(data);
          setIndexFailed(false);
        }
      })
      .catch(() => {
        if (active) setIndexFailed(true);
      });
    return () => {
      active = false;
    };
  }, [source.id, refresh]);
  const groups = index?.groups ?? [];
  const selected = batch || groups[0]?.id || "";
  async function perform(action?: () => Promise<string>) {
    if (busy) return;
    if (!action && (indexFailed || !selected)) {
      setRefresh((value) => value + 1);
      return;
    }
    setBusy(true);
    setBoardFailed(false);
    setBoard(undefined);
    try {
      const id = action ? await action() : selected;
      if (action) setOperationFailed(false);
      setBatch(id);
      try {
        setBoard(await call("candidateBoard", id));
      } catch {
        setBoardFailed(true);
      }
    } catch {
      setOperationFailed(true);
    } finally {
      setRefresh((value) => value + 1);
      setBusy(false);
    }
  }
  const points = new Map<string, string>();
  for (const point of index?.points ?? [])
    if (!points.has(point.rev))
      points.set(
        point.rev,
        ja(point.label) + " · " + clock(point.time) + " · " + short(point.rev),
      );
  return (
    <>
      <div className="my-2 flex flex-wrap gap-1">
        <select
          className="min-w-0 max-w-full flex-1"
          aria-label={tr("比較履歴", "Comparison history")}
          disabled={busy}
          value={selected}
          onChange={(event) => {
            setBatch(event.target.value);
            setBoard(undefined);
            setBoardFailed(false);
          }}
        >
          {!groups.length && (
            <option value="">{tr("比較履歴なし", "No comparisons")}</option>
          )}
          {groups.map((group) => (
            <option key={group.id} value={group.id}>
              {short(group.id)} · {short(group.tree)} · {group.label}
            </option>
          ))}
        </select>
        <button type="button" disabled={busy} onClick={() => perform()}>
          {tr("比較を更新", "Refresh comparison")}
        </button>
      </div>
      <details>
        <summary>
          {tr("同じ版から複数案を作成", "Start multiple candidates")}
        </summary>
        <div className="my-2 flex flex-wrap gap-1">
          <select
            className="min-w-0 max-w-full flex-1"
            aria-label={tr("共通の開始版", "Shared start")}
            disabled={busy}
            value={tree}
            onChange={(event) => setTree(event.target.value)}
          >
            <option value="">
              {tr("開始版を選択", "Choose a checkpoint")}
            </option>
            {[...points].map(([rev, label]) => (
              <option key={rev} value={rev}>
                {label}
              </option>
            ))}
          </select>
          <select
            aria-label={tr("候補数", "Candidate count")}
            disabled={busy}
            value={count}
            onChange={(event) => setCount(Number(event.target.value))}
          >
            {[2, 3, 4].map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </div>
        <textarea
          className="w-full bg-black/30 p-2"
          aria-label={tr("共通の依頼", "Shared prompt")}
          placeholder={tr(
            "各候補に同じ依頼を送信",
            "Send the same task to each candidate",
          )}
          rows={3}
          disabled={busy}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
        />
        <p>
          {tr(
            "記録済みの未追跡ファイルもローカルにコミットされます。秘密情報を確認してください。候補ごとに独立した作業ツリーと分岐元のプロバイダーの利用枠を使います。",
            "Captured untracked files are committed locally. Check for secrets. Each candidate uses its own worktree and counts toward your current provider’s quota.",
          )}
        </p>
        <button
          type="button"
          className="primary"
          disabled={
            busy ||
            !!source.archived ||
            !tree ||
            !prompt.trim() ||
            source.state === "waiting" ||
            source.state === "running"
          }
          onClick={() =>
            perform(async () => {
              const id = await call(
                "createCandidates",
                source.id,
                tree,
                prompt,
                count,
              );
              setPrompt("");
              return id;
            })
          }
        >
          {tr(count + " 案を作成して実行", "Start " + count + " candidates")}
        </button>
      </details>
      {busy && <output>{tr("処理中…", "Working…")}</output>}
      {(operationFailed || boardFailed || indexFailed) && (
        <div role="alert">
          {operationFailed && (
            <p>
              {tr(
                "結果を確認できません。再実行の前に比較履歴、セッション、作成の復旧記録を確認してください。",
                "Couldn't verify the result. Before retrying, check comparison history, sessions and recovery records.",
              )}
            </p>
          )}
          {boardFailed && (
            <p>
              {tr(
                "選択した比較を取得できません。",
                "Could not load the selected comparison.",
              )}
            </p>
          )}
          {indexFailed && (
            <p>
              {tr(
                "比較履歴と開始版を取得できません。",
                "Could not load comparison history and checkpoints.",
              )}
            </p>
          )}
        </div>
      )}
      {board && (
        <Comparison
          board={board}
          open={open}
          busy={busy}
          review={(id, target) =>
            perform(async () => {
              await call("reviewCandidate", board.batch.id, id, target);
              return board.batch.id;
            })
          }
        />
      )}
    </>
  );
}

export function CandidatePanel({ sessions, open }: Props) {
  const [sourceId, setSourceId] = useState("");
  const [expanded, setExpanded] = useState(false);
  const contexts = expanded
    ? sessionContexts(sessions)
    : new Map<string, string>();
  const source = sessions.find((session) => session.id === sourceId);
  if (!sessions.length) return null;
  return (
    <div className="mb-3 rounded bg-[#111713] p-2 text-xs">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {tr("複数案の作成と比較", "Create and compare candidates")}
      </button>
      <div hidden={!expanded}>
        <select
          className="my-1 w-full"
          disabled={!expanded}
          value={sourceId}
          aria-label={tr("分岐元セッション", "Source session")}
          onChange={(event) => setSourceId(event.target.value)}
        >
          <option value="">
            {tr("分岐元セッションを選択", "Choose the source session")}
          </option>
          {expanded &&
            sessions.map((session) => (
              <option key={session.id} value={session.id}>
                {[session.name, contexts.get(session.id)]
                  .filter(Boolean)
                  .join(" · ")}
              </option>
            ))}
        </select>
        {source && <SourcePanel key={source.id} source={source} open={open} />}
      </div>
    </div>
  );
}
