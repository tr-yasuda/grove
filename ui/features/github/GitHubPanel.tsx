import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { Session } from "../../../src/modules/sessions/session.ts";
import { call } from "../../shared/bridge.ts";
import { RefreshCw } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { GitHubConfirmationDialog } from "./GitHubConfirmationDialog.tsx";
import { focusGitHubHeading, GitHubQueryStatus } from "./GitHubFeedback.tsx";
import { GitHubRepository } from "./GitHubRepository.tsx";
import type { Confirmation } from "./confirmation.ts";
import { discardAppliedDrafts } from "./useGitHubDraft.ts";
import { useGitHubCommands } from "./useGitHubCommands.ts";
import { useGitHubQuery } from "./useGitHubQuery.ts";

type Props = {
  session: Session;
  onCreated: (id: string) => void;
  onDraft?: (text: string) => void;
  onClose: () => void;
};

export function GitHubPanel(props: Props) {
  return <GitHubSession key={props.session.id} {...props} />;
}

function GitHubSession({ session, onClose, onDraft, onCreated }: Props) {
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((current) => current + 1), []);
  const load = useCallback(async () => {
    const info = await call("githubLocal", session.id);
    if ("appliedVersions" in info)
      discardAppliedDrafts(session.id, info.appliedVersions);
    return info;
  }, [session.id]);
  const local = useGitHubQuery(load, revision);
  const commands = useGitHubCommands(session.id, refresh);
  const [selectedRepo, setSelectedRepo] = useState<string>();
  const worktree =
    local.value && "worktreeError" in local.value ? undefined : local.value;
  const repositories = [
    ...new Set([
      ...(worktree?.link ? [worktree.link.repo] : []),
      ...(worktree?.repositories ?? []),
    ]),
  ];
  const repo =
    selectedRepo && repositories.includes(selectedRepo)
      ? selectedRepo
      : repositories[0];
  const sessionActive =
    session.state === "running" || session.state === "waiting";
  const disabled =
    local.pending ||
    !!local.error ||
    !!local.value?.uncertain ||
    commands.busy ||
    sessionActive ||
    session.archived === 1;
  const context = useRef({ repo, revision, disabled });
  useLayoutEffect(() => {
    context.current = { repo, revision, disabled };
  }, [repo, revision, disabled]);

  function confirm(request: Confirmation) {
    if (
      !repo ||
      context.current.disabled ||
      context.current.repo !== repo ||
      context.current.revision !== revision
    )
      return;
    commands.requestConfirmation(repo, request);
  }

  return (
    <section data-github-panel aria-label="GitHub" className="panel min-w-0">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-grove-line px-3 py-2">
        <h2
          className="m-0 font-semibold"
          tabIndex={-1}
          ref={focusGitHubHeading}
        >
          GitHub
        </h2>
        <div className="flex flex-wrap gap-1">
          <button type="button" disabled={commands.busy} onClick={refresh}>
            <RefreshCw aria-hidden="true" />
            {tr("再読み込み", "Refresh")}
          </button>
          <button type="button" onClick={onClose}>
            {tr("閉じる", "Close")}
          </button>
        </div>
      </header>
      <div className="grid min-h-0 min-w-0 content-start gap-3 overflow-auto px-3 py-2">
        <GitHubQueryStatus
          pending={local.pending}
          error={
            local.error ??
            (local.value && "worktreeError" in local.value
              ? local.value.worktreeError
              : undefined)
          }
        />
        {commands.busy && <output>{tr("操作中…", "Working…")}</output>}
        {commands.notice &&
          (commands.notice.error ? (
            <p
              role="alert"
              className="whitespace-pre-wrap break-words text-red-300"
            >
              {commands.notice.message}
            </p>
          ) : (
            <output className="whitespace-pre-wrap break-words text-grove-green">
              {commands.notice.message}
            </output>
          ))}
        {sessionActive && (
          <p className="m-0 text-grove-dim">
            {tr(
              "セッションの実行が終わると操作できます。",
              "Operations are available when the session run completes.",
            )}
          </p>
        )}
        {session.archived === 1 && (
          <p className="m-0 text-grove-dim">
            {tr(
              "アーカイブを解除すると操作できます。",
              "Restore the session from the archive to perform operations.",
            )}
          </p>
        )}
        {local.value?.uncertain && (
          <section className="grid gap-2 rounded border border-amber-700/50 p-2">
            <p role="alert">
              {tr(
                "直前の操作の結果を確認できませんでした。GitHub または作業ツリーを開き、操作が反映されたか確認してください。",
                "The last operation's outcome is unknown. Check GitHub or the worktree to see whether the operation took effect.",
              )}
            </p>
            <p className="break-all text-grove-dim">{local.value.uncertain}</p>
            <p>
              {tr(
                "反映済みなら送信後に編集していない下書きだけを消します。未反映なら下書きを残します。どちらを選んでも再送しません。",
                "Applied clears only the unchanged submitted draft. Not applied keeps it. Neither option resends the request.",
              )}
            </p>
            <div className="flex flex-wrap gap-2">
              {[true, false].map((applied) => (
                <button
                  key={String(applied)}
                  type="button"
                  disabled={local.pending || !!local.error || commands.busy}
                  onClick={() => {
                    const pending = local.value;
                    const receipt = pending?.uncertain;
                    if (receipt)
                      void commands.run(async () => {
                        await call(
                          "githubAcknowledge",
                          session.id,
                          receipt,
                          applied,
                        );
                        if (applied && pending?.draftVersion)
                          discardAppliedDrafts(session.id, [
                            pending.draftVersion,
                          ]);
                      });
                  }}
                >
                  {applied
                    ? tr("反映済み", "Applied")
                    : tr("未反映", "Not applied")}
                </button>
              ))}
            </div>
          </section>
        )}
        {worktree && !repositories.length && (
          <p>
            {tr(
              "作業先に GitHub.com の remote が見つかりません。remote を確認してから再読み込みしてください。",
              "No GitHub.com remote was found for this worktree. Check the remote and refresh.",
            )}
          </p>
        )}
        {!!repositories.length && (
          <label className="flex min-w-0 flex-wrap items-center gap-2 text-grove-dim">
            {tr("リポジトリ", "Repository")}
            <select
              className="max-w-full rounded border border-grove-line bg-grove-dark p-1 text-white"
              value={repo}
              disabled={commands.busy || !!commands.confirmation}
              onChange={(event) => setSelectedRepo(event.target.value)}
            >
              {repositories.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
        )}
        {repo && worktree && (
          <GitHubRepository
            key={repo}
            repo={repo}
            local={worktree}
            revision={revision}
            sessionId={session.id}
            disabled={disabled}
            busy={commands.busy}
            confirm={confirm}
            run={commands.run}
            onDraft={onDraft}
            onCreated={(id) => {
              if (commands.alive.current) onCreated(id);
            }}
          />
        )}
      </div>
      {commands.confirmation && (
        <GitHubConfirmationDialog
          repo={commands.confirmation.repo}
          worktree={session.cwd}
          request={commands.confirmation.request}
          disabled={disabled}
          onCancel={commands.cancel}
          onExecute={(account) => {
            if (commands.confirmation && !disabled)
              commands.execute(commands.confirmation, account);
          }}
        />
      )}
    </section>
  );
}
