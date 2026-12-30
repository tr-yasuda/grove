import type { Store } from "../../store.ts";
import { logger } from "../../platform/logger.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import {
  commitStagedChanges,
  previewStagedCommit,
  stagedCommitRecoveryReady,
  StagedCommitStale,
  StagedCommitUnavailable,
  type StagedCommitResult,
} from "../git/stagedCommit.ts";
import {
  inspectStagedReview,
  readStagedReviewFile,
} from "../git/stagedReview.ts";
import { assertOwner } from "../git/worktrees.ts";
import { stagedCommitRecovery } from "./stagedCommitRecovery.ts";

type OpenReview = {
  session: string;
  request: string;
  controller: AbortController;
  inspection: ReturnType<typeof inspectStagedReview>;
  fileRead?: AbortController;
  previewing?: symbol;
  approval?: {
    message: string;
    commit: Awaited<ReturnType<typeof previewStagedCommit>>;
  };
};

export function stagedReviewApi(
  store: Store,
  busy: (id: string) => boolean,
  queuedRead: <T>(
    id: string,
    read: (cwd: string) => Promise<T>,
    signal?: AbortSignal,
  ) => Promise<T>,
) {
  // Only one staged review dialog can be open in the desktop window. A new
  // list invalidates the previous dialog's access to its listed objects.
  let open: OpenReview | undefined;
  const committing = new Set<string>();
  const recovery = stagedCommitRecovery(store.db);

  function checkoutForCommit(review: OpenReview) {
    const { cwd, repo } = store.get(review.session);
    async function verify() {
      await assertOwner(cwd, repo, review.session.slice(0, 8));
      if (review !== open) throw new StagedCommitStale();
      const session = store.get(review.session);
      if (session.cwd !== cwd || session.repo !== repo)
        throw new StagedCommitStale();
      if (session.archived || busy(review.session))
        throw new StagedCommitUnavailable(
          "実行中またはアーカイブ済みのセッションはコミットできません。",
        );
    }
    return { cwd, verify };
  }

  const api = {
    async gitStagedCommitRecovery(session: string) {
      return recovery.get(session);
    },
    async gitStagedCommitAcknowledge(
      session: string,
      request: string,
      mode: "result" | "history",
    ) {
      if (committing.has(session)) return false;
      const { repo } = store.get(session);
      return queuedRead(session, async (cwd) => {
        const pending = recovery.get(session);
        if (
          pending?.request !== request ||
          (mode === "result" &&
            (!pending.result || pending.result.status === "unknown"))
        )
          return false;
        await assertOwner(cwd, repo, session.slice(0, 8));
        if (!(await stagedCommitRecoveryReady(cwd))) return false;
        return recovery.acknowledge(session, request);
      });
    },
    async gitStagedCommitRecoveryReady(session: string) {
      if (committing.has(session)) return false;
      const { repo } = store.get(session);
      return queuedRead(session, async (cwd) => {
        await assertOwner(cwd, repo, session.slice(0, 8));
        return stagedCommitRecoveryReady(cwd);
      });
    },
    async gitStagedCommitPreview(
      session: string,
      reviewRequest: string,
      message: string,
    ) {
      const review = open;
      if (review?.session !== session || review.request !== reviewRequest)
        throw new StagedCommitStale();
      review.approval = undefined;
      const previewing = Symbol();
      review.previewing = previewing;
      const { cwd, verify } = checkoutForCommit(review);
      return withWorktreeLock(cwd, async () => {
        if (recovery.get(session))
          throw Error("前のコミットの結果を確認してください。");
        await verify();
        const { head, commitVersion } = await review.inspection;
        if (!head || !commitVersion) throw new StagedCommitStale();
        const commit = await previewStagedCommit(
          cwd,
          { head, ...commitVersion },
          message,
        );
        await verify();
        if (review.previewing !== previewing) throw new StagedCommitStale();
        review.approval = { message, commit };
        const { request, branch, tree } = commit;
        return { request, branch, head, tree, message: commit.message };
      });
    },
    async gitStagedCommit(
      session: string,
      reviewRequest: string,
      request: string,
      message: string,
    ): Promise<StagedCommitResult> {
      if (recovery.get(session))
        return { status: "failed", reason: "recovery-pending" };
      const review = open;
      const approval = review?.approval;
      if (
        review?.session !== session ||
        review.request !== reviewRequest ||
        approval?.commit.request !== request ||
        approval.message !== message
      )
        return { status: "failed", reason: "stale" };
      review.approval = undefined;
      const { cwd, verify } = checkoutForCommit(review);
      return withWorktreeLock(cwd, async () => {
        committing.add(session);
        try {
          try {
            if (!recovery.begin(session, approval.commit))
              return { status: "failed", reason: "recovery-pending" };
          } catch {
            logger.warn("コミットの復旧記録を保存できませんでした。");
            return { status: "failed", reason: "recovery-unavailable" };
          }
          const result = await commitStagedChanges(
            cwd,
            approval.commit,
            verify,
          );
          try {
            if (recovery.finish(session, request, result)) return result;
          } catch {
            logger.warn("コミット結果を復旧記録に保存できませんでした。");
          }
          return { status: "unknown", reason: "unconfirmed" };
        } finally {
          committing.delete(session);
        }
      });
    },
    gitStagedChanges: async (session: string, request: string) => {
      open?.controller.abort();
      const controller = new AbortController();
      const { signal } = controller;
      const inspection = queuedRead(
        session,
        (cwd) => inspectStagedReview(cwd, signal),
        signal,
      );
      const review = { session, request, controller, inspection };
      open = review;
      try {
        const { head, entries, renameDetectionUnavailable } = await inspection;
        signal.throwIfAborted();
        return {
          head,
          files: entries.map(({ file }) => file),
          renameDetectionUnavailable,
        };
      } catch (error) {
        if (open === review) open = undefined;
        throw error;
      }
    },
    gitStagedCancel: (session: string, request: string) => {
      if (open?.session !== session || open.request !== request) return;
      open.controller.abort();
      open = undefined;
    },
    gitStagedFile: async (session: string, request: string, path: string) => {
      const review = open;
      if (review?.session !== session || review.request !== request)
        return null;
      review.fileRead?.abort();

      const fileRead = new AbortController();
      review.fileRead = fileRead;
      const signal = AbortSignal.any([
        review.controller.signal,
        fileRead.signal,
      ]);
      try {
        const { entries } = await review.inspection;
        signal.throwIfAborted();
        const entry = entries.find(({ file }) => file.path === path);
        if (!entry || entry.file.unsupportedLabel || entry.file.status === "U")
          throw Error("選んだファイルのステージ済み差分を表示できません。");

        const content = await queuedRead(
          session,
          (cwd) => readStagedReviewFile(cwd, entry, signal),
          signal,
        );
        signal.throwIfAborted();
        return content;
      } finally {
        if (review.fileRead === fileRead) review.fileRead = undefined;
      }
    },
  };
  return { api, committing: (id: string) => committing.has(id) };
}
