import type { WorktreeComparison } from "../../../src/modules/workspace/conflicts.ts";

// An unknown merge result must not become a false negative, even for disjoint paths.
export function conflictStatus(
  status: WorktreeComparison["merge"]["status"],
  overlap: boolean,
) {
  if (status !== "clean") return status;
  return overlap ? "overlap" : "separate";
}
