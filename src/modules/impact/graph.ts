import { isTest, references } from "./references.ts";
import { sourceVersion } from "./sourceLines.ts";

export type Impact = {
  path: string;
  via: string;
  line: number;
  distance: number;
  test: boolean;
};
export type ImpactLink = Pick<Impact, "path" | "via" | "line"> & {
  referenceLine: number;
  sourceVersion: string;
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
  omitted = 0,
) {
  const edges = new Map<string, Map<string, number>>();
  const referenceLines = new Map<string, Map<string, number>>();
  let unresolved = 0;
  for (const [path, content] of source) {
    const found = references(path, content, files);
    unresolved += found.unresolved;
    edges.set(path, found.edges);
    if (found.referenceLines.size)
      referenceLines.set(path, found.referenceLines);
    if (edges.size % FILES_PER_YIELD === 0)
      await new Promise<void>((resolve) => setImmediate(resolve));
  }
  const results = affected(changed, edges);
  const direct = results.filter((item) => item.distance === 1).length;
  const tests = results.filter((item) => item.test);
  const visible = [...tests, ...results.filter((item) => !item.test)].slice(
    0,
    MAX_VISIBLE_RESULTS,
  );
  const byPath = new Map(results.map((item) => [item.path, item]));
  const links = new Map<string, ImpactLink>();
  for (const start of visible) {
    for (
      let item: Impact | undefined = start;
      item && !links.has(item.path);
      item = byPath.get(item.via)
    ) {
      const { path, via, line } = item;
      links.set(path, {
        path,
        via,
        line,
        referenceLine: referenceLines.get(path)?.get(via) ?? line,
        sourceVersion: sourceVersion(source.get(path)!),
      });
    }
  }
  return {
    parsed: source.size,
    omitted,
    unresolved,
    total: results.length,
    direct,
    tests: tests.length,
    results: visible,
    links: [...links.values()],
  };
}
