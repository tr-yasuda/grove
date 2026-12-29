import type {
  LiquibaseChange,
  LiquibaseRequest,
  LiquibaseResult,
} from "./contract.ts";
import type { ChangelogGraph } from "./graph.ts";

function reorderedDeclarations(
  before: ChangelogGraph["declarations"],
  after: ChangelogGraph["declarations"],
) {
  const originalOrder = new Map(
    [...before.keys()].map((key, index) => [key, index]),
  );
  const common = [...after.keys()].flatMap((key) => {
    const position = originalOrder.get(key);
    return position === undefined ? [] : [{ key, position }];
  });
  const reordered = new Set<string>();
  let minimumToRight = Number.POSITIVE_INFINITY;
  let maximumToLeft = -1;
  for (let index = 0; index < common.length; index++) {
    const left = common[index];
    if (left.position < maximumToLeft) reordered.add(left.key);
    maximumToLeft = Math.max(maximumToLeft, left.position);
    const right = common[common.length - 1 - index];
    if (right.position > minimumToRight) reordered.add(right.key);
    minimumToRight = Math.min(minimumToRight, right.position);
  }
  return reordered;
}

export function compareChangelogGraphs(
  request: LiquibaseRequest,
  before: ChangelogGraph,
  after: ChangelogGraph,
): LiquibaseResult {
  const issues = [...before.issues, ...after.issues];
  if (before.rootMissing && after.rootMissing)
    issues.push({
      kind: "missingRoot",
      side: "worktree",
      path: request.changelog,
    });
  const completeBefore = before.issues.every(
    ({ kind }) => kind === "optionalInclude",
  );
  const completeAfter = after.issues.every(
    ({ kind }) => kind === "optionalInclude",
  );
  const complete =
    completeBefore &&
    completeAfter &&
    !(before.rootMissing && after.rootMissing);
  const preconditionsChanged =
    complete && before.preconditions !== after.preconditions;
  const reordered = complete
    ? reorderedDeclarations(before.declarations, after.declarations)
    : new Set<string>();
  const changes: LiquibaseChange[] = [];
  for (const [key, current] of after.declarations) {
    if (before.ambiguous.has(key) || after.ambiguous.has(key)) continue;
    const { id, author, logicalPath } = current;
    const previous = before.declarations.get(key);
    if (!previous) {
      if (completeBefore)
        changes.push({
          id,
          author,
          logicalPath,
          status: "added",
          after: current.location,
        });
      continue;
    }
    const changed =
      previous.signature !== current.signature ||
      previous.conditions !== current.conditions ||
      preconditionsChanged ||
      (previous.references !== undefined &&
        current.references !== undefined &&
        previous.references !== current.references);
    if (changed || reordered.has(key))
      changes.push({
        id,
        author,
        logicalPath,
        status: changed ? "changed" : "reordered",
        ...(changed && reordered.has(key) && { reordered: true as const }),
        before: previous.location,
        after: current.location,
      });
  }
  if (completeAfter) {
    for (const [key, previous] of before.declarations) {
      if (before.ambiguous.has(key) || after.declarations.has(key)) continue;
      const { id, author, logicalPath } = previous;
      changes.push({
        id,
        author,
        logicalPath,
        status: "removed",
        before: previous.location,
      });
    }
  }
  return { kind: "compared", complete, preconditionsChanged, changes, issues };
}
