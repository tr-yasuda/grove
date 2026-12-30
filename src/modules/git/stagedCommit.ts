import { randomUUID } from "node:crypto";
import { lstat, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { git, gitReadLocalText, gitText } from "./cli.ts";
import { CommitProcessInterrupted } from "./commitProcess.ts";
import {
  guardedCommitInHistory,
  stagedCommitGuard,
  StagedCommitGuardUnavailable,
  writeStagedCommitGuard,
} from "./stagedCommitGuard.ts";
import {
  copyStagedCommitIndex,
  gitCheckoutPath,
  ownsStagedCommitLock,
  stagedIndexVersion,
  withStagedCommitIndexCopy,
} from "./stagedCommitIndex.ts";
import { checkoutBranch, checkoutHead } from "./stagedReview.ts";
import { revision } from "./validation.ts";

export const MAX_STAGED_COMMIT_MESSAGE_BYTES = 64 * 1024;

function commitMessage(input: string) {
  if (
    !input.trim() ||
    input.includes("\0") ||
    Buffer.from(input).toString("utf8") !== input ||
    Buffer.byteLength(input) > MAX_STAGED_COMMIT_MESSAGE_BYTES
  )
    throw Error("コミットメッセージを確認してください。");
  return input.endsWith("\n") ? input : input + "\n";
}

export type StagedCommitReviewVersion = {
  branch: string;
  head: string;
  index: { path: string; identity: string };
};

type CommitApproval = StagedCommitReviewVersion & {
  request: string;
  tree: string;
  message: string;
};

export type StagedCommitResult = (
  | { status: "committed"; commit: string; branchChanged?: true }
  | { status: "unknown"; reason: "unconfirmed" }
  | { status: "failed"; reason: CommitFailure }
) & { cleanupRequired?: true };

type CommitFailure =
  | "stale"
  | "unavailable"
  | "unsupported"
  | "index-locked"
  | "guard-rejected"
  | "git-failed";

export class StagedCommitUnavailable extends Error {}
export class StagedCommitStale extends Error {
  constructor() {
    super(
      "HEAD、ブランチ、またはステージが変わりました。一覧を更新してください。",
    );
  }
}

async function assertCommitVersion(
  cwd: string,
  review: StagedCommitReviewVersion,
) {
  const index = await stagedIndexVersion(cwd);
  if (
    !index ||
    index.path !== review.index.path ||
    index.identity !== review.index.identity ||
    review.branch !== "refs/heads/ade/" + basename(cwd) ||
    (await checkoutBranch(cwd)) !== review.branch ||
    (await checkoutHead(cwd)) !== review.head
  )
    throw new StagedCommitStale();
}

function exists(path: string) {
  return lstat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return false;
    },
  );
}

export async function stagedCommitRecoveryReady(cwd: string) {
  const index = await gitCheckoutPath(cwd, "index");
  return !(await exists(index + ".lock"));
}

async function assertNoGitOperation(cwd: string) {
  for (const name of [
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "rebase-merge",
    "rebase-apply",
    "sequencer",
  ]) {
    if (await exists(await gitCheckoutPath(cwd, name)))
      throw new StagedCommitUnavailable(
        "進行中の Git 操作を端末で完了してください。",
      );
  }
}

async function stagedTree(cwd: string, index: string) {
  return revision(
    await gitText(
      cwd,
      ["--no-replace-objects", "-c", "core.fsmonitor=false", "write-tree"],
      index,
    ),
  );
}

export function previewStagedCommit(
  cwd: string,
  review: StagedCommitReviewVersion,
  input: string,
) {
  const message = commitMessage(input);
  const request = randomUUID();
  return withStagedCommitIndexCopy(cwd, async ({ directory, saved }) => {
    await assertCommitVersion(cwd, review);
    await assertNoGitOperation(cwd);
    await stagedCommitGuard(cwd, directory, "grove-commit-" + request);
    const tree = await stagedTree(cwd, saved);
    const parentTree = await gitReadLocalText(cwd, [
      "rev-parse",
      review.head + "^{tree}",
    ]);
    if (tree === parentTree)
      throw new StagedCommitUnavailable("ステージ済みの変更がありません。");
    await assertCommitVersion(cwd, review);
    return { ...review, request, message, tree };
  });
}

export async function commitStagedChanges(
  cwd: string,
  approval: CommitApproval,
  verifySession: () => Promise<void>,
): Promise<StagedCommitResult> {
  let result: StagedCommitResult | undefined;
  try {
    await verifySession();
    return await withStagedCommitIndexCopy(
      cwd,
      async ({ directory, original, saved }) => {
        await assertCommitVersion(cwd, approval);
        await assertNoGitOperation(cwd);
        const index = join(directory, "index");
        await copyStagedCommitIndex(saved, index);
        if ((await stagedTree(cwd, index)) !== approval.tree)
          throw new StagedCommitStale();
        const hookName = "grove-commit-" + approval.request;
        const launcher = await writeStagedCommitGuard(
          directory,
          original,
          approval,
          hookName,
        );
        const configuration = await stagedCommitGuard(cwd, directory, hookName);
        await assertCommitVersion(cwd, approval);
        await verifySession();
        let gitRejected = false;
        let cleanupRequired = false;
        try {
          await git(
            cwd,
            [
              "--no-replace-objects",
              ...configuration,
              "-c",
              "i18n.commitEncoding=UTF-8",
              "commit",
              "--quiet",
              "--edit",
              "--no-status",
              "--no-verbose",
              "--cleanup=verbatim",
              "--file=-",
            ],
            index,
            approval.message,
            undefined,
            false,
            launcher,
          );
        } catch (error) {
          gitRejected = typeof (error as { code?: unknown }).code === "number";
          if (error instanceof CommitProcessInterrupted) {
            try {
              if (await ownsStagedCommitLock(original, directory)) {
                if (error.groupExited) await rm(original + ".lock");
                else cleanupRequired = true;
              }
            } catch {
              cleanupRequired = true;
            }
          }
        }
        result = await reconcileStagedCommit(
          cwd,
          approval,
          directory,
          gitRejected,
        );
        if (
          cleanupRequired ||
          (await exists(join(directory, "cleanup-required"))) ||
          (await ownsStagedCommitLock(original, directory))
        )
          result.cleanupRequired = true;
        return result;
      },
    );
  } catch (error) {
    if (result) return { ...result, cleanupRequired: true };
    if (error instanceof StagedCommitStale)
      return { status: "failed", reason: "stale" };
    if (error instanceof StagedCommitGuardUnavailable)
      return { status: "failed", reason: "unsupported" };
    if (error instanceof StagedCommitUnavailable)
      return { status: "failed", reason: "unavailable" };
    return { status: "failed", reason: "git-failed" };
  }
}

async function reconcileStagedCommit(
  cwd: string,
  approval: CommitApproval,
  directory: string,
  gitRejected: boolean,
): Promise<StagedCommitResult> {
  try {
    const { candidate, landed } = await guardedCommitInHistory(
      cwd,
      approval.branch,
      directory,
    );
    if (candidate && landed) {
      const branch = await checkoutBranch(cwd).catch(() => undefined);
      return {
        status: "committed",
        commit: candidate,
        ...(branch !== undefined &&
          branch !== approval.branch && { branchChanged: true }),
      };
    }
    if (await exists(join(directory, "rejected")))
      return { status: "failed", reason: "guard-rejected" };
    if (await exists(join(directory, "unsupported")))
      return { status: "failed", reason: "unsupported" };
    if (await exists(join(directory, "index-locked")))
      return { status: "failed", reason: "index-locked" };
    if (await exists(join(directory, "stale")))
      return { status: "failed", reason: "stale" };
    if (
      gitRejected &&
      !(await exists(join(directory, "committed"))) &&
      (await gitReadLocalText(cwd, [
        "rev-parse",
        "--verify",
        approval.branch,
      ])) === approval.head
    )
      return { status: "failed", reason: "git-failed" };
  } catch {
    // The commit may already have advanced the ref even if verification fails.
  }
  return { status: "unknown", reason: "unconfirmed" };
}
