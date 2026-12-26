import assert from "node:assert/strict";
import { affected } from "../src/modules/impact/graph.ts";
import { quint } from "./quintCli.ts";

const file = "specs/Impact.qnt";
quint("typecheck", file);
const names = ["a", "b", "c"];
const graphs = Array.from({ length: 64 }, (_, mask) =>
  Array.from({ length: 6 }, (_, bit) => !!(mask & (1 << bit))),
);
const output = quint(
  "repl",
  "-q",
  "--backend=typescript",
  "-r",
  file + "::Impact",
  ...graphs.map((graph) => "cases(List(" + graph.join(",") + "))"),
)
  .trim()
  .split(/\r?\n/);
assert.equal(output.length, graphs.length);
graphs.forEach((graph, index) => {
  const edges = new Map<string, Map<string, number>>();
  let bit = 0;
  for (const source of names) {
    const targets = new Map<string, number>();
    for (const target of names)
      if (source !== target && graph[bit++]) targets.set(target, 1);
    edges.set(source, targets);
  }
  const actual = names.map((seed) => {
    const result = affected(new Set([seed]), edges);
    const seen = new Map(result.map((entry) => [entry.path, entry.distance]));
    assert.equal(seen.size, result.length);
    assert(!seen.has(seed));
    for (const entry of result) assert(edges.get(entry.path)?.has(entry.via));
    return names.map((name) => (name === seed ? 0 : (seen.get(name) ?? -1)));
  });
  assert.deepEqual(actual, JSON.parse(output[index]), "graph " + index);
});
