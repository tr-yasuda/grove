import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { StagedCommitResult } from "../git/stagedCommit.ts";
import { revision } from "../git/validation.ts";

const gitRevision = z.string().transform(revision);
const recoveryRow = z.object({
  request: z.uuid(),
  branch: z.string().startsWith("refs/heads/ade/"),
  head: gitRevision,
  tree: gitRevision,
  result: z.string().nullable(),
});

const resultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("committed"),
    commit: gitRevision,
    branchChanged: z.literal(true).optional(),
    cleanupRequired: z.literal(true).optional(),
  }),
  z.object({
    status: z.literal("unknown"),
    reason: z.literal("unconfirmed"),
    cleanupRequired: z.literal(true).optional(),
  }),
  z.object({
    status: z.literal("failed"),
    reason: z.enum([
      "stale",
      "unavailable",
      "unsupported",
      "index-locked",
      "guard-rejected",
      "git-failed",
      "recovery-pending",
      "recovery-unavailable",
    ]),
    cleanupRequired: z.literal(true).optional(),
  }),
]) satisfies z.ZodType<StagedCommitResult>;

type CommitRequest = Omit<z.infer<typeof recoveryRow>, "result">;

export type StagedCommitRecovery = CommitRequest & {
  result?: StagedCommitResult;
};

export function stagedCommitRecovery(db: DatabaseSync) {
  return {
    get(session: string): StagedCommitRecovery | null {
      const row = db
        .prepare(
          "SELECT request,branch,head,tree,result FROM staged_commit_recovery WHERE sid=?",
        )
        .get(session);
      if (!row) return null;
      const { result, ...selection } = recoveryRow.parse(row);
      if (result === null) return selection;
      return { ...selection, result: resultSchema.parse(JSON.parse(result)) };
    },
    begin(session: string, selection: CommitRequest) {
      const { request, branch, head, tree } = selection;
      return (
        db
          .prepare(
            "INSERT INTO staged_commit_recovery(sid,request,branch,head,tree) VALUES(?,?,?,?,?) ON CONFLICT(sid) DO NOTHING",
          )
          .run(session, request, branch, head, tree).changes === 1
      );
    },
    finish(session: string, request: string, result: StagedCommitResult) {
      return (
        db
          .prepare(
            "UPDATE staged_commit_recovery SET result=? WHERE sid=? AND request=? AND result IS NULL",
          )
          .run(JSON.stringify(result), session, request).changes === 1
      );
    },
    acknowledge(session: string, request: string) {
      return (
        db
          .prepare(
            "DELETE FROM staged_commit_recovery WHERE sid=? AND request=?",
          )
          .run(session, request).changes === 1
      );
    },
  };
}
