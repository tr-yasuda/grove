import assert from "node:assert/strict";
import { z } from "zod";
import { jobRevision } from "../ui/features/build/jobRevision.ts";
import { quint } from "./quintCli.ts";

const file = "specs/JobResults.qnt";
quint("typecheck", file);
const [normal, faulty, ...rows] = quint(
  "repl",
  "-q",
  "--backend=typescript",
  "-r",
  file + "::JobResults",
  "safe(false)",
  "safe(true)",
  "cases",
)
  .trim()
  .split(/\r?\n/);
assert.equal(normal, "true");
assert.equal(faulty, "false");
const index = z.int().min(0).max(2);
const flag = z.int().min(0).max(1);
const cases = z
  .array(z.tuple([index, index, flag, flag, index, index]))
  .parse(JSON.parse(rows.join("\n")));
assert.equal(new Set(cases.map((row) => row.slice(0, 4).join(","))).size, 24);
const versions = [undefined, "a".repeat(40), "b".repeat(40)];
for (const [before, observed, failed, location, badge, target] of cases) {
  const revision = versions[before];
  assert.ok(revision);
  assert.deepEqual(
    jobRevision(
      {
        command: "make test",
        revision,
        state: failed ? "failed" : "completed",
        locations: location ? [{ path: "example.ts", line: 1 }] : [],
      },
      versions[observed],
    ),
    { badge: ["unknown", "same", "changed"][badge], target: versions[target] },
  );
}
