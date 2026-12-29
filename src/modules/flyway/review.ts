import { captureFlywayBase } from "./reviewBase.ts";
import { compareFlywayScripts, reviewScripts } from "./reviewComparison.ts";
import type {
  FlywayReviewRequest,
  FlywayReviewResult,
  FlywayReviewSide,
} from "./reviewContract.ts";
import { FlywayReviewInputError } from "./reviewInput.ts";
import { captureFlywayWorktree } from "./reviewWorktree.ts";

export async function compareFlywayMigrations(
  cwd: string,
  request: FlywayReviewRequest,
  signal: AbortSignal,
  verifyOwner: () => Promise<void>,
): Promise<FlywayReviewResult> {
  const roots = [...new Set(request.roots)].sort(
    (left, right) => right.length - left.length,
  );
  let side: FlywayReviewSide = "base";
  try {
    const base = reviewScripts(
      await captureFlywayBase(cwd, request.base, roots, signal),
    );
    side = "worktree";
    const worktree = reviewScripts(
      await captureFlywayWorktree(cwd, roots, signal),
    );
    await verifyOwner();
    signal.throwIfAborted();
    return compareFlywayScripts(base, worktree);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof FlywayReviewInputError)
      return {
        kind: error.kind,
        side,
        ...(error.path && { path: error.path }),
      };
    return { kind: "input", side };
  }
}
