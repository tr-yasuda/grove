import { realpath } from "node:fs/promises";
import { withWorktreeDirectory } from "../git/worktreeDirectory.ts";
import { assertOwner } from "../git/worktrees.ts";
import type { HelmReviewRequest, HelmReviewResult } from "./contract.ts";
import {
  helmBaseInputs,
  HelmInputError,
  helmWorktreeInputs,
} from "./inputs.ts";
import { helmSandbox, renderHelm } from "./render.ts";
import {
  compareHelmManifests,
  type HelmRenderings,
} from "./manifestComparison.ts";

type PendingReview = {
  requestId: string;
  controller: AbortController;
  result: Promise<HelmReviewResult>;
};

export function helmReviewApi(
  inWorktree: <T>(
    id: string,
    use: (cwd: string) => Promise<T>,
    signal?: AbortSignal,
  ) => Promise<T>,
  sessionInfo: (id: string) => { base: string; repo: string; cwd: string },
) {
  const active = new Map<string, PendingReview>();
  let closing = false;

  async function compare(
    id: string,
    request: HelmReviewRequest,
    signal: AbortSignal,
  ): Promise<HelmReviewResult> {
    try {
      const { base, cwd, repo } = sessionInfo(id);
      const prepared = await inWorktree(
        id,
        (worktree) =>
          withWorktreeDirectory(worktree, ".", async ({ path }) => {
            async function verifyCheckout() {
              try {
                if ((await realpath(path)) === worktree) {
                  await assertOwner(
                    worktree,
                    repo,
                    undefined,
                    undefined,
                    signal,
                  );
                  if ((await realpath(path)) === worktree) return;
                }
              } catch {
                signal.throwIfAborted();
              }
              throw new HelmInputError("inputsChanged", "workspace");
            }
            const sandbox = await helmSandbox([cwd, repo]);
            if (!sandbox) return undefined;
            await verifyCheckout();
            const inputs = {
              base: await helmBaseInputs(worktree, base, request, signal),
              workspace: await helmWorktreeInputs(worktree, request, signal),
            };
            await verifyCheckout();
            return { sandbox, inputs };
          }),
        signal,
      );
      if (!prepared) return { kind: "unavailable" };
      const { sandbox, inputs } = prepared;

      const renderings: HelmRenderings = { base: [], workspace: [] };
      // Interleave the two versions so time boundaries are also sampled
      // between renders of each individual version.
      for (const side of ["base", "workspace", "base", "workspace"] as const) {
        const output = await renderHelm(sandbox, inputs[side], request, signal);
        if (output.kind === "rendered") renderings[side].push(output.manifest);
        else if (
          output.kind === "renderFailed" ||
          output.kind === "missingDependencies"
        )
          return { kind: output.kind, side };
        else return { kind: output.kind };
      }
      const workspaceFiles = new Map(
        inputs.workspace.map(({ path, bytes }) => [path, bytes]),
      );
      const matchingInputs =
        inputs.base.length === workspaceFiles.size &&
        inputs.base.every(({ path, bytes }) =>
          workspaceFiles.get(path)?.equals(bytes),
        );
      return await compareHelmManifests(renderings, matchingInputs, signal);
    } catch (error) {
      if (signal.aborted) return { kind: "cancelled" };
      if (error instanceof HelmInputError)
        return error.kind === "limited"
          ? { kind: "limited" }
          : { kind: error.kind, side: error.side };
      return { kind: "unsafeInput", side: "base" };
    }
  }

  function cancelAll() {
    for (const { controller } of active.values()) controller.abort();
  }
  return {
    api: {
      async compareHelmChart(
        session: string,
        requestId: string,
        request: HelmReviewRequest,
      ): Promise<HelmReviewResult> {
        if (closing) return { kind: "unavailable" };
        if (active.has(session)) return { kind: "busy" };
        const controller = new AbortController();
        const result = compare(session, request, controller.signal);
        active.set(session, { requestId, controller, result });
        try {
          return await result;
        } finally {
          active.delete(session);
        }
      },
      async cancelHelmChartComparison(session: string, requestId: string) {
        const review = active.get(session);
        if (review?.requestId !== requestId) return;
        review.controller.abort();
        await review.result;
      },
    },
    cancelAll,
    async shutdown() {
      closing = true;
      cancelAll();
      await Promise.allSettled(
        [...active.values()].map(({ result }) => result),
      );
    },
  };
}
