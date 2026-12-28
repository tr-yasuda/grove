import {
  kustomizeSandbox,
  renderKustomize,
} from "../../platform/kustomizeSandbox.ts";
import type { KustomizeRequest, KustomizeResult } from "./contract.ts";
import {
  committedKustomizeFiles,
  hasKustomization,
  worktreeKustomizeFiles,
} from "./inputs.ts";
import { compareRenderedKustomizations } from "./manifestComparison.ts";

type Review = {
  requestId: string;
  abort: AbortController;
  result: Promise<KustomizeResult>;
};
type QueuedRead = <T>(
  session: string,
  read: (cwd: string) => Promise<T>,
  signal?: AbortSignal,
) => Promise<T>;

export function kustomizeReview(
  queuedRead: QueuedRead,
  repository: (session: string) => string,
) {
  const active = new Map<string, Review>();
  let shuttingDown = false;
  async function compare(
    session: string,
    request: KustomizeRequest,
    signal: AbortSignal,
  ): Promise<KustomizeResult> {
    const inputs = await queuedRead(
      session,
      async (cwd) => {
        const sandbox = await kustomizeSandbox([cwd, repository(session)]);
        if (!sandbox) return { kind: "unavailable" as const };
        const base = await committedKustomizeFiles(cwd, request, signal).catch(
          () => null,
        );
        signal.throwIfAborted();
        if (!base) return { kind: "input" as const, side: "base" as const };
        const worktree = await worktreeKustomizeFiles(
          cwd,
          request,
          signal,
        ).catch(() => null);
        signal.throwIfAborted();
        if (!worktree)
          return { kind: "input" as const, side: "worktree" as const };
        return { kind: "captured" as const, sandbox, base, worktree };
      },
      signal,
    );
    if (inputs.kind !== "captured") return inputs;

    const hasBase = hasKustomization(inputs.base, request.overlay);
    const hasWorktree = hasKustomization(inputs.worktree, request.overlay);
    if (!hasBase && !hasWorktree) return { kind: "missing" };
    const base = hasBase
      ? await renderKustomize(
          inputs.sandbox,
          inputs.base,
          request.overlay,
          signal,
        )
      : { kind: "rendered" as const, manifest: Buffer.alloc(0) };
    if (base.kind !== "rendered") return { kind: base.kind, side: "base" };
    const worktree = hasWorktree
      ? await renderKustomize(
          inputs.sandbox,
          inputs.worktree,
          request.overlay,
          signal,
        )
      : { kind: "rendered" as const, manifest: Buffer.alloc(0) };
    if (worktree.kind !== "rendered")
      return { kind: worktree.kind, side: "worktree" };
    return compareRenderedKustomizations(
      base.manifest,
      worktree.manifest,
      signal,
    );
  }
  function cancelAll() {
    for (const review of active.values()) review.abort.abort();
  }
  return {
    api: {
      async compareKustomize(
        session: string,
        request: KustomizeRequest,
        requestId: string,
      ): Promise<KustomizeResult> {
        if (shuttingDown) return { kind: "unavailable" };
        if (active.has(session)) return { kind: "busy" };
        const abort = new AbortController();
        const result = compare(session, request, abort.signal).catch(
          (): KustomizeResult =>
            abort.signal.aborted
              ? { kind: "cancelled" }
              : { kind: "input", side: "worktree" },
        );
        active.set(session, { requestId, abort, result });
        try {
          return await result;
        } finally {
          active.delete(session);
        }
      },
      cancelKustomize(session: string, requestId: string) {
        const review = active.get(session);
        if (review?.requestId === requestId) review.abort.abort();
      },
    },
    cancelAll,
    async shutdown() {
      shuttingDown = true;
      cancelAll();
      await Promise.allSettled(
        [...active.values()].map(({ result }) => result),
      );
    },
  };
}
