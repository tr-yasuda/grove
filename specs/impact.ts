import assert from "node:assert/strict";
import { selectSources } from "../src/modules/impact/api.ts";
import { analyze } from "../src/modules/impact/graph.ts";
import { typecheckQuint, quintLines } from "./quintCli.ts";

const file = "specs/Impact.qnt";
typecheckQuint(file);
const names = ["a.ts", "b.ts", "c.ts"];
const graphs = Array.from({ length: 64 }, (_, mask) =>
  Array.from({ length: 6 }, (_, bit) => !!(mask & (1 << bit))),
);
const scans = [];
for (const present of [true, false])
  for (const supported of [true, false])
    for (const tooLarge of [true, false]) {
      const path = supported ? "config.ts" : "config.json";
      const record = `100644 blob ${"a".repeat(40)} ${tooLarge ? 300000 : 8}\t${path}\0`;
      const { files, selected, sourceCount } = selectSources(
        Buffer.from(present ? record : ""),
      );
      scans.push({
        expression: `scan(${present},${supported},${tooLarge})`,
        actual: [
          Number(files.has(path)),
          selected.length,
          sourceCount - selected.length,
        ],
      });
    }
const output = quintLines(
  file + "::Impact",
  ...graphs.map((graph) => "cases(List(" + graph.join(",") + "))"),
  ...scans.map((row) => row.expression),
);
assert.equal(output.length, graphs.length + 8);
scans.forEach(({ actual, expression }, index) =>
  assert.deepEqual(
    actual,
    JSON.parse(output[graphs.length + index]),
    expression,
  ),
);
for (const [index, graph] of graphs.entries()) {
  const edges = new Map<string, Map<string, number>>();
  let bit = 0;
  for (const source of names) {
    const targets = new Map<string, number>();
    for (const target of names)
      if (source !== target && graph[bit++])
        targets.set(target, targets.size + 1);
    edges.set(source, targets);
  }
  const sources = new Map(
    [...edges].map(([source, targets]) => [
      source,
      [...targets.keys()].map((target) => `import "./${target}";`).join("\n"),
    ]),
  );
  const actual = [];
  for (const seed of names) {
    const report = await analyze(new Set(names), sources, new Set([seed]));
    const seen = new Map(
      report.results.map((entry) => [entry.path, entry.distance]),
    );
    assert.equal(seen.size, report.results.length);
    assert(!seen.has(seed));
    const routeLinks = new Map(report.links.map((link) => [link.path, link]));
    assert.equal(routeLinks.size, report.links.length);
    assert.deepEqual([...routeLinks.keys()].sort(), [...seen.keys()].sort());
    for (const result of report.results) {
      let path = result.path;
      for (let step = 0; step < result.distance; step++) {
        const link = routeLinks.get(path);
        assert(link, `graph ${index}: ${path} → ${seed}`);
        assert.equal(edges.get(path)?.get(link.via), link.line);
        assert.equal(link.referenceLine, link.line);
        path = link.via;
      }
      assert.equal(path, seed);
    }
    actual.push(
      names.map((name) => (name === seed ? 0 : (seen.get(name) ?? -1))),
    );
  }
  assert.deepEqual(actual, JSON.parse(output[index]), "graph " + index);
}
