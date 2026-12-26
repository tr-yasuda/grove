import assert from "node:assert/strict";
import { z } from "zod";
import { quint } from "./quintCli.ts";
import { launchAllowed, reaches } from "../src/modules/planning/policy.ts";
const file = "specs/Planning.qnt";
quint("typecheck", file);
const run = (...args: string[]) =>
  quint(
    "repl",
    "-q",
    "--backend=typescript",
    "-r",
    file + "::Planning",
    ...args,
  ).trim();
const rows = z
  .array(z.tuple([z.int(), z.int(), z.int(), z.int()]))
  .parse(JSON.parse(run("graphCases")));
assert.equal(new Set(rows.map((r) => r.slice(0, 3).join())).size, 576);
for (const [mask, a, b, expected] of rows) {
  const graph = new Map<string, string[]>();
  let bit = 1;
  for (const source of ["0", "1", "2"]) {
    const others = ["0", "1", "2"].filter((id) => id !== source);
    graph.set(
      source,
      others.filter(() => {
        const on = !!(bit & mask);
        bit *= 2;
        return on;
      }),
    );
  }
  assert.equal(Number(reaches(graph, String(b), String(a))), expected);
}
const cases = [];
for (const active of [0, 1, 2, 3])
  for (const limit of [1, 2, 3])
    for (const blocked of [true, false])
      for (const busy of [true, false])
        cases.push({
          q: "admit(" + [active, limit, blocked, busy].join() + ")",
          actual: launchAllowed(active, limit, blocked, busy),
        });
assert.deepEqual(
  run(...cases.map((c) => c.q)).split(/\r?\n/),
  cases.map((c) => String(c.actual)),
);
