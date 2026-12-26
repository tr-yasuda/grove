import type { Change } from "../../shared/bridge.ts";

export type Viewed = Map<string, string>;

export function restoreViewed(value: unknown): Viewed {
  const viewed: Viewed = new Map();
  if (Array.isArray(value)) {
    for (const pair of value) {
      if (
        Array.isArray(pair) &&
        pair.length === 2 &&
        typeof pair[0] === "string" &&
        typeof pair[1] === "string"
      )
        viewed.set(pair[0], pair[1]);
    }
  }
  return viewed;
}

export function reviewState(viewed: Viewed, change: Change) {
  const previous = viewed.get(change.path);
  if (!previous) return "unseen";
  return previous === change.version ? "viewed" : "changed";
}

export function toggleViewed(viewed: Viewed, change: Change) {
  const updated = new Map(viewed);
  if (reviewState(viewed, change) === "viewed") updated.delete(change.path);
  else if (change.version) updated.set(change.path, change.version);
  return updated;
}

export function isSinceReview(
  base: string,
  point: string,
  pinnedTarget: boolean,
) {
  return !!point && base === point && !pinnedTarget;
}
