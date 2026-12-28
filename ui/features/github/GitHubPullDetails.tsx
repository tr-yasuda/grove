import { useMemo, useState } from "react";
import type { GitHubLink } from "../../../src/modules/github/links.ts";
import type {
  GitHubPull,
  GitHubReviewThread,
} from "../../../src/modules/github/read.ts";
import { tr } from "../../shared/ja.ts";
import { GitHubDiffViewer } from "./GitHubDiffViewer.tsx";
import { focusGitHubHeading, GitHubPartial } from "./GitHubFeedback.tsx";
import { GitHubPullOperations } from "./GitHubPullOperations.tsx";
import { GitHubThreadOperations } from "./GitHubThreadOperations.tsx";
import { GitHubWorkflow } from "./GitHubWorkflow.tsx";
import type { Confirmation } from "./confirmation.ts";
import {
  parseGitHubDiff,
  selectGitHubLines,
  type GitHubDiffSelection,
} from "./diff.ts";

type Props = {
  repo: string;
  pull: GitHubPull;
  sessionId: string;
  revision: number;
  disabled: boolean;
  stale: boolean;
  uncertain?: string;
  mergeBlock?: string;
  confirm: (request: Confirmation) => void;
  onDraft?: (text: string) => void;
  linked: boolean;
  link: GitHubLink;
  onLink: (link: GitHubLink | null) => void;
  onCreate: () => void;
};

export function GitHubPullDetails({
  repo,
  pull,
  sessionId,
  revision,
  disabled,
  stale,
  uncertain,
  mergeBlock,
  confirm,
  onDraft,
  linked,
  link,
  onLink,
  onCreate,
}: Props) {
  const files = useMemo(() => parseGitHubDiff(pull.diff), [pull.diff]);
  const [selected, setSelected] = useState<{
    diff: string;
    base: string;
    head: string;
    ids: string[];
  }>();
  const [lines, setLines] = useState<{
    diff: string;
    base: string;
    head: string;
    selection: GitHubDiffSelection;
  }>();
  const currentVersion = {
    diff: pull.diff,
    base: pull.baseSha,
    head: pull.headSha,
  };
  const matchesVersion = (value?: typeof currentVersion) =>
    value?.diff === pull.diff &&
    value.base === pull.baseSha &&
    value.head === pull.headSha;
  const selectedIds = selected && matchesVersion(selected) ? selected.ids : [];
  const lineSelection =
    lines && matchesVersion(lines) ? lines.selection : undefined;
  const threads = pull.threads.map((thread) => {
    const file = files.find(({ path }) => path === thread.path);
    const anchor =
      !thread.isOutdated &&
      file &&
      thread.line !== null &&
      (!thread.startSide || thread.startSide === thread.side)
        ? selectGitHubLines(
            file,
            thread.side,
            thread.startLine ?? thread.line,
            thread.line,
          )
        : undefined;
    return { thread, anchor };
  });
  const chosen = threads.filter(
    ({ thread, anchor }) =>
      anchor && !thread.isResolved && selectedIds.includes(thread.id),
  );
  const checks = [...pull.checks, ...pull.runs];
  function draft() {
    if (!onDraft) return;
    const excerpts = chosen.flatMap(({ thread, anchor }) =>
      anchor
        ? [
            `${anchor.path}:${anchor.startLine ? `${anchor.startLine}–` : ""}${anchor.line} (${anchor.side})\n${anchor.excerpt}\n${thread.comments.map(({ author, body }) => `${author}: ${body}`).join("\n")}`,
          ]
        : [],
    );
    onDraft(
      `${tr("次の GitHub レビュー指摘に対応してください。", "Address these GitHub review comments.")}\n${repo}#${pull.number} (${pull.url})\n${tr("base ブランチの先端", "Base branch tip")} ${pull.baseSha}\nhead ${pull.headSha}\n${tr("以下は GitHub の PR 差分上の行番号です。LEFT は分岐点側の行で、base の先端とは異なる場合があります。", "Line numbers refer to the GitHub PR diff. LEFT refers to the merge base and may differ from the base branch tip.")}\n\n${excerpts.join("\n\n")}`,
    );
  }
  return (
    <article className="grid min-w-0 gap-3">
      <header className="grid min-w-0 gap-1">
        <h3
          className="m-0 break-words font-semibold"
          tabIndex={-1}
          ref={focusGitHubHeading}
        >
          #{pull.number} {pull.title}
        </h3>
        <p className="m-0 break-words text-grove-dim">
          {pull.state}
          {pull.draft ? " · Draft" : ""} · {pull.author} · {pull.baseRef} ←{" "}
          {pull.headRef}
        </p>
        <p className="m-0 break-all text-grove-dim">{pull.url}</p>
        <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 text-xs text-grove-dim">
          <dt>base</dt>
          <dd className="m-0 break-all font-mono">{pull.baseSha}</dd>
          <dt>head</dt>
          <dd className="m-0 break-all font-mono">{pull.headSha}</dd>
        </dl>
      </header>
      <details>
        <summary>
          {tr("レビュー履歴", "Review history")} · {pull.reviewDecision ?? "—"}{" "}
          · {pull.mergeable}
        </summary>
        {pull.reviews?.map((review, index) => (
          <article key={index} className="grid gap-1 break-words">
            <strong>
              {review.author?.login ?? "—"} · {review.state}
            </strong>
            <span className="text-grove-dim break-all">
              {review.submittedAt} · {review.commit?.oid}
            </span>
            <p className="whitespace-pre-wrap">{review.body}</p>
          </article>
        ))}
      </details>
      {pull.body && (
        <p className="m-0 whitespace-pre-wrap break-words">{pull.body}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="primary whitespace-normal"
          disabled={disabled}
          onClick={onCreate}
        >
          {tr("PR から新規セッション", "New session from PR")}
        </button>
        <button
          type="button"
          className="whitespace-normal"
          disabled={disabled}
          onClick={() => onLink(link)}
        >
          {linked
            ? tr("PR の紐付け情報を更新", "Refresh linked PR status")
            : tr("セッションに PR を紐付ける", "Link PR to this session")}
        </button>
        {linked && (
          <button
            type="button"
            className="whitespace-normal"
            disabled={disabled}
            onClick={() => onLink(null)}
          >
            {tr("PR の紐付けを解除", "Unlink PR")}
          </button>
        )}
      </div>
      {pull.incomplete && <GitHubPartial />}
      <details className="min-w-0 rounded border border-grove-line p-2">
        <summary className="cursor-pointer">
          {tr("チェックと Actions", "Checks and Actions")}
        </summary>
        <p className="text-grove-dim">
          {tr(
            "head のチェックと同じ SHA の実行を表示しています。マージ前に GitHub で必須チェックを確認してください。",
            "Showing checks and runs for the head SHA. Verify required checks on GitHub before merging.",
          )}
        </p>
        {pull.checks.length > 0 && (
          <ul className="min-w-0 list-none space-y-1 p-0">
            {pull.checks.map((check, index) => (
              <li key={index} className="break-words">
                {check.name} · {check.conclusion ?? check.status}
              </li>
            ))}
          </ul>
        )}
        {!checks.length && (
          <p className="text-grove-dim">
            {tr("チェックの結果はありません。", "There are no check results.")}
          </p>
        )}
        <div className="grid min-w-0 gap-2">
          {pull.runs.map((run) => (
            <GitHubWorkflow
              key={run.id}
              repo={repo}
              run={run}
              confirm={confirm}
              disabled={disabled}
              onDraft={onDraft}
              revision={revision}
              nested
            />
          ))}
        </div>
      </details>
      <section className="grid min-w-0 gap-2">
        <h4 className="m-0 font-semibold">{tr("差分", "Diff")}</h4>
        <GitHubDiffViewer
          key={`${pull.baseSha}/${pull.headSha}`}
          files={files}
          selection={lineSelection}
          onSelect={(selection) =>
            setLines(selection ? { ...currentVersion, selection } : undefined)
          }
        />
        {pull.diff ? (
          <details className="min-w-0">
            <summary className="cursor-pointer text-grove-dim">
              {tr("差分のテキスト", "Diff text")}
            </summary>
            <pre className="max-h-72 overflow-auto rounded border border-grove-line bg-grove-dark p-2">
              {pull.diff}
            </pre>
          </details>
        ) : (
          <p className="m-0 text-grove-dim">
            {tr(
              "表示できる差分がありません。",
              "No diff is available to display.",
            )}
          </p>
        )}
      </section>
      <GitHubPullOperations
        mergeBlock={mergeBlock}
        pull={pull}
        selection={lineSelection}
        confirm={confirm}
        disabled={disabled}
        sessionId={sessionId}
      />
      <section className="grid min-w-0 gap-2">
        <h4 className="m-0 font-semibold">
          {tr("レビュースレッド", "Review threads")}
        </h4>
        {!threads.length && (
          <p className="m-0 text-grove-dim">
            {tr(
              "表示できるスレッドがありません。",
              "No review threads are available to display.",
            )}
          </p>
        )}
        <ul className="m-0 grid min-w-0 list-none gap-2 p-0">
          {threads.map(({ thread, anchor }) => (
            <li
              key={thread.id}
              className="grid min-w-0 gap-2 rounded border border-grove-line p-2"
            >
              {anchor && !thread.isResolved ? (
                <label className="flex min-w-0 items-baseline gap-2 break-all">
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(thread.id)}
                    disabled={stale}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      setSelected({
                        ...currentVersion,
                        ids: checked
                          ? [...selectedIds, thread.id]
                          : selectedIds.filter((id) => id !== thread.id),
                      });
                    }}
                  />
                  {thread.path}:{anchor.startLine ? `${anchor.startLine}–` : ""}
                  {anchor.line} ({anchor.side})
                </label>
              ) : (
                <p className="m-0 break-all text-grove-dim">
                  {thread.path}
                  {thread.line !== null
                    ? `:${thread.line} (${thread.side})`
                    : ""}{" "}
                  ·{" "}
                  {thread.isResolved
                    ? tr("解決済み", "Resolved")
                    : tr(
                        "現在の差分で場所を確認できません",
                        "Location unavailable in the current diff",
                      )}
                </p>
              )}
              {anchor && (
                <pre className="m-0 overflow-auto whitespace-pre-wrap break-all rounded bg-grove-dark p-2 text-xs">
                  {anchor.excerpt}
                </pre>
              )}
              {uncertain && (
                <small className="break-all text-grove-dim">
                  thread {thread.id}
                  {thread.comments[0] &&
                    ` · discussion_r${thread.comments[0].id}`}
                </small>
              )}
              <ThreadComments thread={thread} />
              <GitHubThreadOperations
                pull={pull}
                thread={thread}
                confirm={confirm}
                disabled={disabled}
                sessionId={sessionId}
              />
            </li>
          ))}
        </ul>
        {threads.length > 0 && (
          <button
            type="button"
            className="w-fit whitespace-normal"
            disabled={!onDraft || !chosen.length || stale}
            onClick={draft}
          >
            {tr("修正依頼の下書きに追加", "Add to request draft")}
          </button>
        )}
      </section>
    </article>
  );
}

function ThreadComments({ thread }: { thread: GitHubReviewThread }) {
  return thread.comments.map(({ id, author, body }) => (
    <div key={id} className="min-w-0">
      <p className="m-0 break-words font-medium">{author}</p>
      <p className="m-0 whitespace-pre-wrap break-words">{body}</p>
    </div>
  ));
}
