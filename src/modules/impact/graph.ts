import { isTest, references } from "./references.ts";

export type Impact = {
  path: string;
  via: string;
  line: number;
  distance: number;
  test: boolean;
};
// Reverse breadth-first traversal chooses one shortest chain per file.
// Seeds are already changed, so cycles never make them count as dependants.
export function affected(
  changed: Set<string>,
  edges: Map<string, Map<string, number>>,
) {
  const reverse = new Map<string, Map<string, number>>();
  for (const [importer, targets] of edges) {
    for (const [target, line] of targets) {
      let links = reverse.get(target);
      if (!links) {
        links = new Map();
        reverse.set(target, links);
      }
      links.set(importer, line);
    }
  }
  const seen = new Set(changed);
  const queue = [...changed].map((path) => ({ path, distance: 0 }));
  const results: Impact[] = [];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const { path: via, distance } = queue[cursor];
    for (const [path, line] of reverse.get(via) ?? []) {
      if (seen.has(path)) continue;
      seen.add(path);
      const item = {
        path,
        via,
        line,
        distance: distance + 1,
        test: isTest(path),
      };
      queue.push(item);
      results.push(item);
    }
  }
  return results;
}

// Keep the IPC response small. Full counts and omitted files are reported.
const MAX_VISIBLE_RESULTS = 100;
// Let other IPC requests proceed between groups of source files.
const FILES_PER_YIELD = 32;
export async function analyze(
  files: Set<string>,
  source: Map<string, string>,
  changed: Set<string>,
) {
  const edges = new Map<string, Map<string, number>>();
  let unresolved = 0;
  for (const [path, content] of source) {
    const found = references(path, content, files);
    unresolved += found.unresolved;
    edges.set(path, found.edges);
    if (edges.size % FILES_PER_YIELD === 0)
      await new Promise<void>((resolve) => setImmediate(resolve));
  }
  const results = affected(changed, edges);
  const direct = results.filter((item) => item.distance === 1).length;
  const tests = results.filter((item) => item.test);
  return {
    parsed: source.size,
    omitted: files.size - source.size,
    unresolved,
    total: results.length,
    direct,
    tests: tests.length,
    results: [...tests, ...results.filter((item) => !item.test)].slice(
      0,
      MAX_VISIBLE_RESULTS,
    ),
  };
}
