import type { JobResult } from "../../../src/modules/build/jobResult.ts";

// Only compare with the observed worktree, never a historical review target.
export function jobRevision(result: JobResult, observed?: string) {
  const { revision, state, locations } = result;
  const badge = !observed
    ? "unknown"
    : observed === revision
      ? "same"
      : "changed";
  const target = state === "failed" && locations.length ? revision : undefined;
  return { badge, target };
}
