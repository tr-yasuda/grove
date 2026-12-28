import { useCallback, useState, type SyntheticEvent } from "react";
import type { GitHubRun } from "../../../src/modules/github/read.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import {
  focusGitHubHeading,
  GitHubPartial,
  GitHubQueryStatus,
} from "./GitHubFeedback.tsx";
import type { Confirmation } from "./confirmation.ts";
import { useGitHubQuery } from "./useGitHubQuery.ts";

export function GitHubWorkflow({
  repo,
  run,
  disabled,
  confirm,
  onDraft,
  revision,
  nested,
}: {
  repo: string;
  run: GitHubRun;
  disabled: boolean;
  confirm: (request: Confirmation) => void;
  onDraft?: (text: string) => void;
  revision: number;
  nested?: boolean;
}) {
  const [attempt, setAttempt] = useState<number>();
  return (
    <article className="grid min-w-0 gap-2 rounded border border-grove-line p-2">
      <h4
        className="m-0 break-words font-semibold"
        tabIndex={-1}
        ref={nested ? undefined : focusGitHubHeading}
      >
        {run.name || `#${run.id}`}
      </h4>
      <p className="m-0 break-words text-grove-dim">
        #{run.id} · {run.conclusion ?? run.status} · {tr("試行", "Attempt")}{" "}
        {run.attempt}
      </p>
      <p className="m-0 break-all text-grove-dim">{run.url}</p>
      <div className="flex flex-wrap gap-2">
        {run.status === "completed" && run.conclusion !== "success" && (
          <button
            type="button"
            aria-expanded={attempt === run.attempt}
            onClick={() =>
              setAttempt((current) =>
                current === run.attempt ? undefined : run.attempt,
              )
            }
          >
            {tr("失敗ジョブのログ", "Failed job logs")}
          </button>
        )}
        {run.status === "completed" && (
          <button
            type="button"
            disabled={disabled}
            onClick={() =>
              confirm({
                title: tr("ワークフローを再実行", "Rerun workflow"),
                details: `${run.name}\n${run.url}\n${tr("試行", "Attempt")} ${run.attempt}\nhead ${run.headSha}`,
                action: {
                  kind: "rerun",
                  runId: run.id,
                  headSha: run.headSha,
                  attempt: run.attempt,
                },
              })
            }
          >
            {tr("再実行の確認", "Confirm rerun")}
          </button>
        )}
      </div>
      {attempt === run.attempt && (
        <WorkflowLogs
          key={run.attempt}
          repo={repo}
          run={run}
          onDraft={onDraft}
          revision={revision}
        />
      )}
    </article>
  );
}

function WorkflowLogs({
  repo,
  run,
  onDraft,
  revision,
}: {
  repo: string;
  run: GitHubRun;
  onDraft?: (text: string) => void;
  revision: number;
}) {
  const load = useCallback(
    () => call("githubLogs", repo, run.id, run.attempt),
    [repo, run.id, run.attempt],
  );
  const logs = useGitHubQuery(load, revision);
  return (
    <div className="grid min-w-0 gap-2">
      <GitHubQueryStatus pending={logs.pending} error={logs.error} />
      {logs.value?.incomplete && <GitHubPartial />}
      {logs.value?.jobs.map((job) => (
        <JobLog
          key={job.id}
          name={job.name}
          log={job.log}
          onDraft={
            onDraft
              ? (excerpt) =>
                  onDraft(
                    `${tr("失敗した GitHub Actions ジョブを調べてください。", "Investigate this failed GitHub Actions job.")}\n${repo} · ${job.name}\n${job.url}\n${tr("試行", "Attempt")} ${run.attempt}\nhead ${run.headSha}\n\n${excerpt}`,
                  )
              : undefined
          }
        />
      ))}
      {logs.value && !logs.value.jobs.length && (
        <p>
          {tr(
            "表示できる失敗ジョブのログがありません。",
            "There are no failed job logs to display.",
          )}
        </p>
      )}
    </div>
  );
}

function JobLog({
  name,
  log,
  onDraft,
}: {
  name: string;
  log: string;
  onDraft?: (text: string) => void;
}) {
  const [selection, setSelection] = useState<{
    log: string;
    excerpt: string;
  }>();
  const excerpt = selection?.log === log ? selection.excerpt : "";
  function select(event: SyntheticEvent<HTMLTextAreaElement>) {
    const { selectionStart, selectionEnd } = event.currentTarget;
    setSelection({ log, excerpt: log.slice(selectionStart, selectionEnd) });
  }
  return (
    <div className="grid min-w-0 gap-1">
      <label className="grid min-w-0 gap-1">
        {name}
        <textarea
          readOnly
          rows={12}
          wrap="off"
          className="w-full min-w-0 rounded border border-grove-line bg-grove-dark p-2 font-mono"
          value={log}
          onSelect={select}
        />
      </label>
      <button
        type="button"
        className="w-fit whitespace-normal"
        disabled={!onDraft || !excerpt}
        onClick={() => onDraft?.(excerpt)}
      >
        {tr(
          "選択したログを依頼の下書きに追加",
          "Add selected log to request draft",
        )}
      </button>
    </div>
  );
}
