export function launchAllowed(
  active: number,
  limit: number,
  blocked: boolean,
  busy: boolean,
) {
  return !blocked && !busy && active < limit;
}

export function reaches(
  graph: ReadonlyMap<string, readonly string[]>,
  from: string,
  target: string,
) {
  const queue = [from];
  const seen = new Set<string>();
  while (queue.length) {
    const id = queue.pop();
    if (!id || seen.has(id)) continue;
    if (id === target) return true;
    seen.add(id);
    for (const dependency of graph.get(id) ?? []) queue.push(dependency);
  }
  return false;
}
