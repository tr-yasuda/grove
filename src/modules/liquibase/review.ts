import { gitReadLocalText } from "../git/cli.ts";
import { resolveCommit } from "../git/revisionComparison.ts";
import { compareChangelogGraphs } from "./compare.ts";
import type { LiquibaseRequest, LiquibaseResult } from "./contract.ts";
import { readChangelogGraph } from "./graph.ts";
import {
  committedLiquibaseInput,
  LiquibaseInputError,
  worktreeLiquibaseInput,
} from "./inputs.ts";

type QueuedRead = <T>(
  session: string,
  read: (cwd: string) => Promise<T>,
  signal?: AbortSignal,
) => Promise<T>;

export function liquibaseReview(
  queuedRead: QueuedRead,
  hasCheckpoint: (session: string, revision: string) => boolean,
) {
  const pending = new Map<
    string,
    {
      requestId: string;
      controller: AbortController;
      result: Promise<LiquibaseResult>;
    }
  >();
  let closing = false;
  function cancelAll() {
    for (const comparison of pending.values()) comparison.controller.abort();
  }
  return {
    api: {
      async compareLiquibase(
        session: string,
        request: LiquibaseRequest,
        requestId: string,
      ): Promise<LiquibaseResult> {
        if (closing) return { kind: "unavailable" };
        if (pending.has(session)) return { kind: "busy" };
        const controller = new AbortController();
        const signal = controller.signal;
        const result = queuedRead(
          session,
          async (cwd): Promise<LiquibaseResult> => {
            const { base } = request;
            const commit = await resolveCommit(cwd, base, signal).catch(
              () => undefined,
            );
            signal.throwIfAborted();
            if (commit !== base) {
              if (!hasCheckpoint(session, base))
                return { kind: "invalidBaseline" };
              const tree = await gitReadLocalText(
                cwd,
                ["rev-parse", "--verify", "--end-of-options", `${base}^{tree}`],
                { signal },
              ).catch(() => undefined);
              signal.throwIfAborted();
              if (tree !== base) return { kind: "invalidBaseline" };
            }
            const before = await readChangelogGraph(
              "base",
              request,
              committedLiquibaseInput(cwd, base, signal),
              signal,
            );
            const worktree = worktreeLiquibaseInput(cwd, signal);
            const after = await readChangelogGraph(
              "worktree",
              request,
              worktree.read,
              signal,
            );
            await worktree.verify();
            signal.throwIfAborted();
            return compareChangelogGraphs(request, before, after);
          },
          signal,
        ).catch((error: unknown): LiquibaseResult => {
          if (signal.aborted) return { kind: "cancelled" };
          if (
            error instanceof LiquibaseInputError &&
            error.kind === "inputChanged"
          )
            return { kind: "inputChanged" };
          return { kind: "unavailable" };
        });
        pending.set(session, { requestId, controller, result });
        try {
          return await result;
        } finally {
          pending.delete(session);
        }
      },
      cancelLiquibase(session: string, requestId: string) {
        const current = pending.get(session);
        if (current?.requestId === requestId) current.controller.abort();
      },
    },
    cancelAll,
    async shutdown() {
      closing = true;
      cancelAll();
      await Promise.allSettled(
        [...pending.values()].map(({ result }) => result),
      );
    },
  };
}
