import { useCallback, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { GitHubQueryStatus } from "./GitHubFeedback.tsx";
import type { Confirmation } from "./confirmation.ts";
import { useGitHubQuery } from "./useGitHubQuery.ts";

export function GitHubConfirmationDialog({
  repo,
  worktree,
  request,
  disabled,
  onCancel,
  onExecute,
}: {
  repo: string;
  worktree: string;
  request: Confirmation;
  disabled: boolean;
  onCancel: () => void;
  onExecute: (account?: number) => void;
}) {
  const { action, title, details } = request;
  const usesGit =
    action.kind === "commit" ||
    action.kind === "push" ||
    action.kind === "pushToPull";
  const [revision, setRevision] = useState(0);
  const lookup = useCallback(
    async () => (usesGit ? undefined : call("githubViewer")),
    [usesGit],
  );
  const account = useGitHubQuery(lookup, revision);
  const viewer = account.pending || account.error ? undefined : account.value;
  const canExecute = !disabled && (usesGit || !!viewer);
  return (
    <Modal title={title} close={onCancel}>
      <div className="dialog grid max-h-[85vh] max-w-[90vw] gap-2 overflow-auto">
        <h3>{title}</h3>
        <div className="grid min-w-0 gap-1">
          <p className="m-0 break-all text-grove-dim">
            {repo}
            {"number" in action && ` #${action.number}`}
          </p>
          {"number" in action && "baseSha" in action && (
            <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 text-xs text-grove-dim">
              <dt>base</dt>
              <dd className="m-0 break-all font-mono">{action.baseSha}</dd>
              <dt>head</dt>
              <dd className="m-0 break-all font-mono">{action.headSha}</dd>
            </dl>
          )}
          {usesGit ? (
            <p className="m-0 break-all text-grove-dim">{worktree}</p>
          ) : (
            <>
              <GitHubQueryStatus
                pending={account.pending}
                error={account.error}
              />
              {viewer && (
                <dl className="m-0 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2">
                  <dt>{tr("GitHub アカウント", "GitHub account")}</dt>
                  <dd className="m-0 break-all font-semibold">
                    {viewer.login}
                  </dd>
                </dl>
              )}
              {account.error && (
                <button
                  type="button"
                  onClick={() => setRevision((current) => current + 1)}
                >
                  {tr("アカウントを再確認", "Check account again")}
                </button>
              )}
            </>
          )}
        </div>
        <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-words rounded border border-grove-line bg-grove-dark p-2">
          {details}
        </pre>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onCancel}>
            {tr("取り消す", "Cancel")}
          </button>
          <button
            type="button"
            className="primary"
            disabled={!canExecute}
            onClick={() => {
              if (canExecute) onExecute(viewer?.id);
            }}
          >
            {tr("実行する", "Execute")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
