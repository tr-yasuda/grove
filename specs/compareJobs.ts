import assert from "node:assert/strict";
import { Store } from "../src/store.ts";
import { comparisonAllowed } from "../src/modules/build/comparisons.ts";
import { quint } from "./quintCli.ts";
const file = "specs/CompareJobs.qnt";
quint("typecheck", file);
const cases: { expression: string; actual: boolean | number }[] = [
  { expression: "stable(false)", actual: true },
  { expression: "stable(true)", actual: false },
];
const flags = [true, false];
for (const different of flags)
  for (const ready of flags)
    for (const first of flags)
      for (const second of flags) {
        cases.push({
          expression: `allowed(${different},${ready},${first},${second})`,
          actual: comparisonAllowed(
            "a",
            different ? "b" : "a",
            ready,
            first,
            second,
          ),
        });
      }
const store = new Store(":memory:");
const outcomes = ["completed", "failed", "interrupted"] as const;
try {
  for (const [left, first] of outcomes.entries())
    for (const [right, later] of outcomes.entries()) {
      const child = String(left) + right;
      store.add({
        id: child,
        name: child,
        repo: "repo",
        cwd: child,
        base: "base",
        state: "running",
        archived: 0,
      });
      store.db
        .prepare(
          "INSERT INTO job_comparisons(child,source,batch,side,target,command,created) VALUES(?,?,?,0,'tree','test',0)",
        )
        .run(child, child, child);
      const sequence = store.log(child, "output", "first");
      store.finish(child, first, []);
      store.transition(child, "start");
      store.log(child, "output", "later");
      store.finish(child, later, []);
      const row = store.db
        .prepare("SELECT state,ceiling FROM job_comparisons WHERE child=?")
        .get(child);
      assert.equal(row?.ceiling, sequence);
      cases.push({
        expression: `finish(finish(0,${left + 1},false),${right + 1},false)`,
        actual: 1 + outcomes.findIndex((state) => state === row?.state),
      });
    }
} finally {
  store.db.close();
}
const output = quint(
  "repl",
  "-q",
  "--backend=typescript",
  "-r",
  file + "::CompareJobs",
  ...cases.map((row) => row.expression),
)
  .trim()
  .split(/\r?\n/);
assert.equal(cases.length, 27);
assert.equal(output.length, cases.length);
cases.forEach(({ expression, actual }, i) =>
  assert.equal(output[i], String(actual), expression),
);
