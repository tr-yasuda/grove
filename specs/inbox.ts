import assert from "node:assert/strict";
import { phases } from "../src/modules/sessions/lifecycle.ts";
import { filters, matches } from "../ui/features/sessions/inbox.ts";
import { quint } from "./quintCli.ts";
const file = "specs/Inbox.qnt";
quint("typecheck", file);
const cases = phases.flatMap((state, phase) =>
  [0, 1].flatMap((archived) =>
    filters.map((filter, index) => ({
      expression: `visible(${phase},${!!archived},${index})`,
      actual: matches({ state, archived }, filter),
    })),
  ),
);
const outputs = quint(
  "repl",
  "-q",
  "--backend=typescript",
  "-r",
  file + "::Inbox",
  ...cases.map((row) => row.expression),
)
  .trim()
  .split(/\r?\n/);
assert.equal(outputs.length, cases.length);
cases.forEach(({ expression, actual }, i) =>
  assert.equal(outputs[i], String(actual), expression),
);
