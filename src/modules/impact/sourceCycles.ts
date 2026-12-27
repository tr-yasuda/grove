import type { StaticReferences } from "./staticReferences.ts";

type ReferenceGraph = StaticReferences["edges"];
type Step = { from: string; to: string; line: number };
type Cycle = { steps: Step[]; omittedSteps: number };

// The report crosses IPC. Keep the total count and the closing edge even when
// there are too many changed references or steps to send the entire list.
const MAX_VISIBLE_CYCLES_PER_SIDE = 12;
const MAX_VISIBLE_STEPS_PER_CYCLE = 12;

function finishOrder(edges: ReferenceGraph) {
  const seen = new Set<string>();
  const finished: string[] = [];
  for (const start of edges.keys()) {
    if (seen.has(start)) continue;
    seen.add(start);
    const active = [{ path: start, targets: edges.get(start)?.keys() }];
    while (active.length) {
      const { path, targets } = active[active.length - 1];
      const next = targets?.next();
      if (!next || next.done) {
        finished.push(path);
        active.pop();
      } else if (!seen.has(next.value)) {
        const target = next.value;
        seen.add(target);
        active.push({ path: target, targets: edges.get(target)?.keys() });
      }
    }
  }
  return finished;
}

function cycleComponents(edges: ReferenceGraph) {
  const reverse = new Map<string, string[]>();
  for (const [from, targets] of edges) {
    for (const to of targets.keys()) {
      const importers = reverse.get(to);
      if (importers) importers.push(from);
      else reverse.set(to, [from]);
    }
  }
  // Traversing the transposed graph in reverse finish order labels each
  // strongly connected component without an independent search per edge.
  const component = new Map<string, string>();
  for (const start of finishOrder(edges).reverse()) {
    if (component.has(start)) continue;
    component.set(start, start);
    const pending = [start];
    for (let index = 0; index < pending.length; index++) {
      for (const importer of reverse.get(pending[index]) ?? []) {
        if (component.has(importer)) continue;
        component.set(importer, start);
        pending.push(importer);
      }
    }
  }
  return component;
}

function describeCycle(edges: ReferenceGraph, changed: Step): Cycle {
  const { to: start, from: end } = changed;
  const visited = new Set([start]);
  const queue = [start];
  const incoming = new Map<string, Step>();
  for (let index = 0; index < queue.length && !visited.has(end); index++) {
    const from = queue[index];
    for (const [to, line] of edges.get(from) ?? []) {
      if (visited.has(to)) continue;
      visited.add(to);
      incoming.set(to, { from, to, line });
      queue.push(to);
    }
  }
  const returnSteps: Step[] = [];
  // Both endpoints are in the same strongly connected component, so the
  // search has recorded an incoming step for each vertex on the return path.
  for (let to = end; to !== start;) {
    const step = incoming.get(to)!;
    returnSteps.push(step);
    to = step.from;
  }
  const steps = [changed, ...returnSteps.reverse()];
  if (steps.length <= MAX_VISIBLE_STEPS_PER_CYCLE)
    return { steps, omittedSteps: 0 };
  return {
    steps: [
      ...steps.slice(0, MAX_VISIBLE_STEPS_PER_CYCLE - 1),
      steps[steps.length - 1],
    ],
    omittedSteps: steps.length - MAX_VISIBLE_STEPS_PER_CYCLE,
  };
}

function changedCyclePaths(
  version: StaticReferences,
  other: StaticReferences,
  pathsInOtherVersion: Map<string, string>,
) {
  const components = cycleComponents(version.edges);
  const paths: Cycle[] = [];
  let total = 0;
  for (const [from, targets] of version.edges) {
    const otherFrom = pathsInOtherVersion.get(from) ?? from;
    if (other.unscanned.has(otherFrom)) continue;
    const otherTargets = other.edges.get(otherFrom);
    const ambiguousTargets = other.ambiguous.get(otherFrom);
    for (const [to, line] of targets) {
      const otherTo = pathsInOtherVersion.get(to) ?? to;
      if (
        otherTargets?.has(otherTo) ||
        ambiguousTargets?.has(otherTo) ||
        components.get(from) !== components.get(to)
      )
        continue;
      total++;
      if (paths.length < MAX_VISIBLE_CYCLES_PER_SIDE)
        paths.push(describeCycle(version.edges, { from, to, line }));
    }
  }
  return { total, paths };
}

export function compareSourceCycles(
  previous: StaticReferences,
  current: StaticReferences,
  renamedPaths = new Map<string, string>(),
) {
  const originalPaths = new Map(
    Array.from(renamedPaths, ([before, after]) => [after, before]),
  );
  return {
    introduced: changedCyclePaths(current, previous, originalPaths),
    resolved: changedCyclePaths(previous, current, renamedPaths),
    previous: previous.coverage,
    current: current.coverage,
  };
}
