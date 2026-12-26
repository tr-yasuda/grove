import { useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import type { Api } from "../../../src/service.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { useGitHubDraft } from "./useGitHubDraft.ts";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import type { Confirmation } from "./confirmation.ts";

type Props = {
  repo: string;
  local: Pick<
    Extract<Awaited<ReturnType<Api["githubLocal"]>>, { head: string }>,
    | "id"
    | "link"
    | "branch"
    | "head"
    | "staged"
    | "tree"
    | "stagedFiles"
    | "pushRepositories"
  >;
  confirm: (request: Confirmation) => void;
  revision: number;
};

const draftPullSchema = z.object({
  base: z.string(),
  title: z.string(),
  body: z.string(),
});
const emptyPull = { base: "", title: "", body: "" };
const commitMessageSchema = z.string();

type Destination = "linked" | "draft";

export function GitHubPublish(props: Props) {
  const { repo, local } = props;
  const scope = JSON.stringify([
    local.id,
    repo.toLowerCase(),
    local.branch,
    local.branch ? null : local.head,
  ]);
  return <PublishForm key={scope} {...props} scope={scope} />;
}

function PublishForm({
  repo,
  local,
  confirm,
  revision,
  scope,
}: Props & { scope: string }) {
  const active = useDialogLifetime();
  const commitDraft = useGitHubDraft(
    `draft:github:commit:${scope}`,
    commitMessageSchema,
    "",
  );
  const pullDraft = useGitHubDraft(
    `draft:github:pull:${scope}`,
    draftPullSchema,
    emptyPull,
  );
  const message = commitDraft.value;
  const { base, title, body } = pullDraft.value;
  const [checking, setChecking] = useState<Destination | null>(null);
  const [destinationError, setDestinationError] = useState<{
    destination: Destination;
    message: string;
  }>();
  const { branch, head, link, staged, tree, stagedFiles, pushRepositories } =
    local;
  const currentRepo = repo.toLowerCase();
  const canPush = pushRepositories.includes(currentRepo);
  const linkedNumber =
    link?.repo.toLowerCase() === currentRepo ? link.number : null;
  const destinationLookup = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    return () => destinationLookup.current?.abort();
  }, [repo, branch, head, revision, pushRepositories, linkedNumber]);

  async function checkDestination(
    destination: Destination,
    check: (
      signal: AbortSignal,
      fail: (message: string) => void,
    ) => Promise<void>,
    errorMessage: string,
  ) {
    if (destinationLookup.current) return;
    const lookup = new AbortController();
    destinationLookup.current = lookup;
    setChecking(destination);
    setDestinationError(undefined);
    const fail = (message: string) =>
      setDestinationError({ destination, message });
    try {
      await check(lookup.signal, fail);
    } catch {
      if (!lookup.signal.aborted) fail(errorMessage);
    } finally {
      destinationLookup.current = null;
      if (active.current) setChecking(null);
    }
  }

  function destinationStatus(destination: Destination) {
    if (checking === destination)
      return (
        <output>
          {tr("GitHub の送信先を確認中…", "Checking the GitHub destination…")}
        </output>
      );
    if (destinationError?.destination === destination) {
      return <p role="alert">{destinationError.message}</p>;
    }
  }

  function confirmLinkedUpdate() {
    if (!branch || linkedNumber === null) return;
    void checkDestination(
      "linked",
      async (signal, fail) => {
        const pull = await call("githubPull", repo, linkedNumber);
        if (signal.aborted) return;
        if (pull.number !== linkedNumber || pull.state !== "open") {
          fail(
            tr(
              "紐付けた PR は開いていません。",
              "The linked pull request is no longer open.",
            ),
          );
          return;
        }
        if (pull.headSha === head) {
          fail(
            tr(
              "PR に現在の HEAD が反映されています。",
              "The pull request already points to this HEAD.",
            ),
          );
          return;
        }
        const { headRepo, headRef, headSha } = pull;
        if (!headRepo || !pushRepositories.includes(headRepo.toLowerCase())) {
          fail(
            tr(
              "PR のヘッドリポジトリにプッシュできません。Git remote の送信先を確認してください。",
              "There is no push destination for the pull request’s head repository. Check your Git remotes.",
            ),
          );
          return;
        }
        const target = `${headRepo} / ${headRef}`;
        confirm({
          title: tr("紐付けた PR を更新", "Update linked pull request"),
          details: [
            `${repo} #${linkedNumber}`,
            headRepo.toLowerCase() === currentRepo
              ? tr(`送信先: ${target}`, `Destination: ${target}`)
              : tr(
                  `フォークへの送信先: ${target}`,
                  `Fork destination: ${target}`,
                ),
            tr(
              `GitHub の現在の head: ${headSha}`,
              `Current GitHub head: ${headSha}`,
            ),
            tr(`プッシュする HEAD: ${head}`, `HEAD to push: ${head}`),
          ].join("\n"),
          action: {
            kind: "pushToPull",
            head,
            branch,
            number: linkedNumber,
            headRepo,
            headRef,
            headSha,
          },
        });
      },
      tr(
        "紐付けた PR を取得できませんでした。PR と GitHub CLI の認証を確認してください。",
        "Could not load the linked pull request. Check the pull request and GitHub CLI authentication.",
      ),
    );
  }

  function confirmDraft() {
    const baseBranch = base.trim();
    if (!canPush || !branch || !baseBranch || !title.trim()) return;
    void checkDestination(
      "draft",
      async (signal, fail) => {
        const [baseSha, headSha] = await Promise.all([
          call("githubBranch", repo, baseBranch),
          call("githubBranch", repo, branch),
        ]);
        if (signal.aborted) return;
        if (headSha !== head) {
          fail(
            tr(
              "GitHub のブランチが現在の HEAD と一致しません。プッシュしてからやり直してください。",
              "The GitHub branch differs from this worktree’s HEAD. Push the commit and try again.",
            ),
          );
          return;
        }
        confirm({
          title: tr("Draft PR を作成", "Create draft pull request"),
          details: [
            repo,
            tr(
              `ベース: ${baseBranch} (${baseSha})`,
              `Base: ${baseBranch} (${baseSha})`,
            ),
            `Head: ${branch} (${headSha})`,
            "",
            title,
            "",
            body,
          ].join("\n"),
          action: {
            kind: "createDraft",
            base: baseBranch,
            head: branch,
            baseSha,
            headSha,
            title,
            body,
          },
          onSuccess: pullDraft.clearSubmitted,
        });
      },
      tr(
        "GitHub のブランチを取得できませんでした。ベースブランチとプッシュ先を確認してからやり直してください。",
        "Could not load the GitHub branches. Check the base branch and push destination, then try again.",
      ),
    );
  }

  return (
    <section className="grid min-w-0 gap-2">
      {!branch && (
        <p>
          {tr(
            "ブランチをチェックアウトすると、コミットとプッシュができます。",
            "Check out a branch to commit and push.",
          )}
        </p>
      )}
      <h3>{tr("コミット", "Commit")}</h3>
      {branch && !staged && (
        <p>
          {tr(
            "セッション内のターミナルで git add を実行し、GitHub パネルを再読み込みしてください。",
            "Run git add in the session terminal, then refresh the GitHub panel.",
          )}
        </p>
      )}
      <label className="grid gap-1">
        {tr("コミットメッセージ", "Commit message")}
        <textarea
          className="min-w-0 border border-grove-line p-2"
          value={message}
          onChange={(event) => commitDraft.save(event.target.value)}
        />
      </label>
      <button
        className="whitespace-normal"
        type="button"
        disabled={!!checking || !branch || !staged || !tree || !message.trim()}
        onClick={() => {
          if (!branch || !staged || !tree || !message.trim()) return;
          confirm({
            title: tr("ステージ済みの変更をコミット", "Commit staged changes"),
            details: [
              tr(`ブランチ: ${branch}`, `Branch: ${branch}`),
              `HEAD: ${head}`,
              tr(
                `ステージ済みのファイル (tree: ${tree})`,
                `Staged files (tree: ${tree})`,
              ),
              ...stagedFiles,
              "",
              message,
            ].join("\n"),
            action: { kind: "commit", head, tree, message, branch },
            onSuccess: commitDraft.clearSubmitted,
          });
        }}
      >
        {tr("コミットを確認", "Review commit")}
      </button>
      <h3>{tr("プッシュ", "Push")}</h3>
      {!canPush && (
        <p>
          {tr(
            "このリポジトリにプッシュするには、セッションの Git remote の送信先を設定してください。",
            "To push to this repository, configure a push destination in the session’s Git remotes.",
          )}
        </p>
      )}
      <button
        className="whitespace-normal"
        type="button"
        disabled={!!checking || !branch || !canPush}
        onClick={() => {
          if (!branch || !canPush) return;
          confirm({
            title: tr("コミットをプッシュ", "Push commit"),
            details: [
              tr(
                `送信先: ${repo} / ${branch}`,
                `Destination: ${repo} / ${branch}`,
              ),
              `HEAD: ${head}`,
            ].join("\n"),
            action: { kind: "push", head, branch },
          });
        }}
      >
        {tr("プッシュを確認", "Review push")}
      </button>
      {linkedNumber !== null && (
        <button
          className="whitespace-normal"
          type="button"
          disabled={!!checking || !branch}
          onClick={confirmLinkedUpdate}
        >
          {tr("紐付けた PR を更新", "Update linked pull request")}
        </button>
      )}
      {destinationStatus("linked")}
      <h3>Draft PR</h3>
      <label className="grid gap-1">
        {tr("ベースブランチ", "Base branch")}
        <input
          className="min-w-0 border border-grove-line p-2"
          value={base}
          readOnly={checking === "draft"}
          spellCheck={false}
          onChange={(event) =>
            pullDraft.save({ ...pullDraft.value, base: event.target.value })
          }
        />
      </label>
      <label className="grid gap-1">
        {tr("PR のタイトル", "Pull request title")}
        <input
          className="min-w-0 border border-grove-line p-2"
          value={title}
          readOnly={checking === "draft"}
          onChange={(event) =>
            pullDraft.save({ ...pullDraft.value, title: event.target.value })
          }
        />
      </label>
      <label className="grid gap-1">
        {tr("PR の本文", "Pull request description")}
        <textarea
          className="min-w-0 border border-grove-line p-2"
          value={body}
          readOnly={checking === "draft"}
          onChange={(event) =>
            pullDraft.save({ ...pullDraft.value, body: event.target.value })
          }
        />
      </label>
      <button
        className="whitespace-normal"
        type="button"
        disabled={
          !!checking || !branch || !canPush || !base.trim() || !title.trim()
        }
        onClick={confirmDraft}
      >
        {tr("Draft PR を確認", "Review draft pull request")}
      </button>
      {destinationStatus("draft")}
    </section>
  );
}
