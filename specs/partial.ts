import assert from "node:assert/strict";
import { z } from "zod";
import { applyHunk } from "../src/modules/git/partialDiff.ts";
import { matchesRecovery } from "../src/modules/workspace/partial.ts";
import { quint } from "./quintCli.ts";

const file = "specs/Partial.qnt";
quint("typecheck", file);
const [ok, faulty, ...rows] = quint(
  "repl",
  "-q",
  "--backend=typescript",
  "-r",
  file + "::Partial",
  "safe(false)",
  "safe(true)",
  "[edits,undo]",
)
  .trim()
  .split(/\r?\n/);
assert.equal(ok, "true");
assert.equal(faulty, "false");
const [edits, undo] = z
  .tuple([z.unknown(), z.unknown()])
  .parse(JSON.parse(rows.join("\n")));
const flag = z.int().min(0).max(1);
const actions = ["stage", "discard"] as const;
const changes = z
  .array(z.tuple([flag, flag, flag, flag, flag, flag]))
  .length(4)
  .parse(edits);
assert.equal(new Set(changes.map((row) => row.slice(0, 2).join(","))).size, 4);
for (const [action, start, s0, s1, w0, w1] of changes) {
  const span = { start, count: 1 };
  const content = applyHunk(
    actions[action],
    { before: span, after: span, patch: "" },
    "0\n0\n",
    "1\n1\n",
  );
  assert.equal(action === 0 ? content : "0\n0\n", s0 + "\n" + s1 + "\n");
  assert.equal(action === 1 ? content : "1\n1\n", w0 + "\n" + w1 + "\n");
}
const recoveries = z
  .array(z.tuple([flag, z.int().min(0).max(4), flag]))
  .length(10)
  .parse(undo);
assert.equal(
  new Set(recoveries.map((row) => row.slice(0, 2).join(","))).size,
  10,
);
for (const [kind, fault, allowed] of recoveries) {
  const original = {
    index: "staged",
    work: "work",
    head: "head",
    mode: "100644",
    replacement: "replacement",
    action: actions[kind],
  } as const;
  assert.equal(
    matchesRecovery(original, {
      index: fault === 1 ? "changed" : kind === 0 ? "replacement" : "staged",
      work: fault === 2 ? "changed" : kind === 1 ? "replacement" : "work",
      mode: fault === 3 ? "100755" : "100644",
      head: fault === 4 ? "changed" : "head",
    }),
    !!allowed,
  );
}
