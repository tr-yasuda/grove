import { fc, test } from "@fast-check/vitest";
import { expect } from "vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import { affected } from "./graph.ts";

const paths = ["a.ts", "b.ts", "c.test.ts", "d.ts", "e.ts", "f.spec.ts"];
const node = fc.integer({ min: 0, max: paths.length - 1 });
const edge = fc.tuple(node, node, fc.integer({ min: 1, max: 500 }));

test.prop(
  [
    fc.uniqueArray(edge, {
      selector: ([from, to]) => from * paths.length + to,
    }),
    fc.uniqueArray(node, { minLength: 1 }),
  ],
  propertySettings(200),
)(
  "循環と合流がある依存グラフでも、変更対象までの最短距離と参照行を返す",
  (links, changed) => {
    const edges = new Map(
      paths.map((path) => [path, new Map<string, number>()]),
    );
    const distances = paths.map((_, from) =>
      paths.map((_, to) => (from === to ? 0 : Infinity)),
    );
    for (const [from, to, line] of links) {
      edges.get(paths[from])!.set(paths[to], line);
      if (from !== to) distances[from][to] = 1;
    }
    for (const pivot of paths.keys())
      for (const from of paths.keys())
        for (const to of paths.keys())
          distances[from][to] = Math.min(
            distances[from][to],
            distances[from][pivot] + distances[pivot][to],
          );

    const expectedDistances = distances.map((row) =>
      Math.min(...changed.map((target) => row[target])),
    );
    const actual = affected(
      new Set(changed.map((index) => paths[index])),
      edges,
    );
    expect(actual.map(({ path }) => path).sort()).toEqual(
      paths.filter(
        (_, index) =>
          expectedDistances[index] > 0 &&
          Number.isFinite(expectedDistances[index]),
      ),
    );
    for (const { path, via, line, distance, test: testFile } of actual) {
      expect(distance).toBe(expectedDistances[paths.indexOf(path)]);
      expect(distance - 1).toBe(expectedDistances[paths.indexOf(via)]);
      expect(edges.get(path)!.get(via)).toBe(line);
      expect(testFile).toBe(path === "c.test.ts" || path === "f.spec.ts");
    }
  },
);
