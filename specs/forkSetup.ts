import assert from "node:assert/strict";
import { historyLimit } from "../src/modules/provisioning/fork.ts";
import { editSetup, resolveStep } from "../ui/features/build/setup.ts";
import { quint } from "./quintCli.ts";
const file = "specs/ForkSetup.qnt";
quint("typecheck", file);
const cases: { expression: string; actual: boolean | number | number[] }[] = [
  { expression: "safe", actual: true },
  { expression: "frozen", actual: true },
];
function step(index: number) {
  return { key: String(index), command: "command" + index, group: "test" };
}
for (const plan of [[], [0], [1], [0, 1], [1, 0]]) {
  for (const key of [0, 1]) {
    (["add", "up", "remove"] as const).forEach((operation, op) => {
      cases.push({
        expression: `edit(List(${plan.join(",")}),${key},${op})`,
        actual: editSetup(plan.map(step), step(key), operation).map((row) =>
          Number(row.key),
        ),
      });
    });
  }
}
for (const key of [0, 1])
  for (const command of [0, 1]) {
    cases.push({
      expression: `linked(${key === 0},${command === 0})`,
      actual: !!resolveStep(
        { key: step(key).key, command: step(command).command },
        [step(0)],
      ),
    });
  }
for (let until = 0; until <= 3; until++)
  for (let cursor = -1; cursor <= 5; cursor++) {
    cases.push({
      expression: `limit(${until},${cursor})`,
      actual: historyLimit(until, cursor < 0 ? undefined : cursor),
    });
  }
const output = quint(
  "repl",
  "-q",
  "--backend=typescript",
  "-r",
  file + "::ForkSetup",
  ...cases.map((row) => row.expression),
)
  .trim()
  .split(/\r?\n/);
assert.equal(cases.length, 64);
assert.equal(output.length, cases.length);
cases.forEach(({ expression, actual }, index) =>
  assert.deepEqual(JSON.parse(output[index]), actual, expression),
);
