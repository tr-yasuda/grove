import { expect, it } from "vitest";
import { compareSourceCycles } from "./sourceCycles.ts";
import type { StaticReferences } from "./staticReferences.ts";

function graph(edges: StaticReferences["edges"]): StaticReferences {
  return {
    edges,
    unscanned: new Set(),
    ambiguous: new Map(),
    coverage: { skipped: 0, parseErrors: 0, unresolved: 0 },
  };
}

it("循環が表示上限を超えても件数と代表経路の始点・終点を保持する", () => {
  const paths = Array.from({ length: 14 }, (_, index) => `file${index}.ts`);
  const edges = new Map(
    paths.map((from, index) => [
      from,
      new Map([[paths[(index + 1) % paths.length], index + 1]]),
    ]),
  );
  const result = compareSourceCycles(graph(new Map()), graph(edges)).introduced;
  expect(result.total).toBe(14);
  expect(result.paths).toHaveLength(12);
  expect(result.paths[0].steps).toHaveLength(12);
  expect(result.paths[0].steps[0]).toEqual({
    from: "file0.ts",
    to: "file1.ts",
    line: 1,
  });
  expect(result.paths[0].steps.at(-1)).toEqual({
    from: "file13.ts",
    to: "file0.ts",
    line: 14,
  });
  expect(result.paths[0].omittedSteps).toBe(2);
});

it("戻り経路が複数ある循環には最短の経路を表示する", () => {
  const previous = graph(
    new Map([
      [
        "b.ts",
        new Map([
          ["c.ts", 1],
          ["a.ts", 2],
        ]),
      ],
      ["c.ts", new Map([["a.ts", 7]])],
      ["detached.ts", new Map([["a.ts", 3]])],
    ]),
  );
  const current = graph(
    new Map([...previous.edges, ["a.ts", new Map([["b.ts", 4]])]]),
  );
  const result = compareSourceCycles(previous, current).introduced;
  expect(result).toEqual({
    total: 1,
    paths: [
      {
        steps: [
          { from: "a.ts", to: "b.ts", line: 4 },
          { from: "b.ts", to: "a.ts", line: 2 },
        ],
        omittedSteps: 0,
      },
    ],
  });
});

it("自己参照と行き止まりが途中にあっても、追加した参照から戻る経路を保持する", () => {
  const previous = graph(
    new Map([
      [
        "b.ts",
        new Map([
          ["unused.ts", 1],
          ["b.ts", 2],
          ["c.ts", 3],
        ]),
      ],
      ["c.ts", new Map([["a.ts", 1]])],
    ]),
  );
  const current = graph(
    new Map([...previous.edges, ["a.ts", new Map([["b.ts", 5]])]]),
  );
  expect(compareSourceCycles(previous, current).introduced).toEqual({
    total: 1,
    paths: [
      {
        steps: [
          { from: "a.ts", to: "b.ts", line: 5 },
          { from: "b.ts", to: "c.ts", line: 3 },
          { from: "c.ts", to: "a.ts", line: 1 },
        ],
        omittedSteps: 0,
      },
    ],
  });
});
