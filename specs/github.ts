import assert from "node:assert/strict";
import { z } from "zod";
import { quint } from "./quintCli.ts";
import {
  canMerge,
  completeChecks,
  withMerge,
} from "../src/modules/github/policy.ts";
const spec = "specs/Github.qnt";
quint("typecheck", spec);
const cases: { expression: string; actual: string }[] = [];
for (let mask = 0; mask < 16; mask++) {
  cases.push({
    expression: "allowed(" + mask + ")",
    actual: String(
      canMerge(!!(mask & 1), !!(mask & 2), !!(mask & 4), !!(mask & 8)),
    ),
  });
}
for (const count of [0, 1, 99, 100, 101]) {
  cases.push({
    expression: "complete(" + count + ")",
    actual: String(completeChecks(count)),
  });
}

const first = { repository: "org/repo", number: 17, method: "merge" };
async function compareDispatch(busy: boolean) {
  for (const repository of ["ORG/Repo", "org/other"])
    for (const number of [17, 18])
      for (const method of ["merge", "squash", "rebase", "admin", ""]) {
        const actual = await withMerge(
          { repository, number, method },
          async (selected) => selected,
        ).catch((error: unknown) => {
          if (error instanceof z.ZodError) return "invalid";
          if (error instanceof Error && error.message.includes("処理中"))
            return "busy";
          throw error;
        });
        cases.push({
          expression: `dispatch(${JSON.stringify(method)},${repository === "ORG/Repo"},${number === 17},${busy})`,
          actual: JSON.stringify(actual),
        });
      }
}
// Compare while the first PR is held and again after the slot is released.
await withMerge(first, () => compareDispatch(true));
await compareDispatch(false);
const outputs = quint(
  "repl",
  "-q",
  "--backend=typescript",
  "-r",
  spec + "::Github",
  ...cases.map(({ expression }) => expression),
)
  .trim()
  .split(/\r?\n/);
assert.equal(outputs.length, cases.length);
cases.forEach(({ expression, actual }, index) =>
  assert.equal(outputs[index], actual, expression),
);
