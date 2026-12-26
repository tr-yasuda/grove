import { z } from "zod";
import assert from "node:assert/strict";
import { phases } from "../src/modules/sessions/lifecycle.ts";
import {
  filters,
  matches,
  sessionRows,
  cycleTarget,
} from "../ui/features/sessions/inbox.ts";
import { quint } from "./quintCli.ts";
const file = "specs/Inbox.qnt";
quint("typecheck", file);
const cases: { expression: string; actual: boolean | number }[] =
  phases.flatMap((state, phase) =>
    [0, 1].flatMap((archived) =>
      filters.map((filter, index) => ({
        expression: `visible(${phase},${!!archived},${index})`,
        actual: matches({ state, archived }, filter),
      })),
    ),
  );
cases.push(
  { expression: "onlyListed(false)", actual: true },
  { expression: "onlyListed(true)", actual: false },
);
for (let mask = 0; mask < 8; mask++) {
  const sessions = [0, 1, 2, 3].map((row) => ({
    id: String(row),
    name: String(row),
    repo: "repo",
    cwd: String(row),
    base: "base",
    archived: Number(row === 3),
    state:
      row === 3 || mask & (1 << row)
        ? ("failed" as const)
        : ("running" as const),
  }));
  for (const mode of [0, 1, 2]) {
    const { visibleSessions } = sessionRows(sessions, mode === 2, mode === 1);
    for (const { id } of sessions)
      for (const back of [false, true])
        cases.push({
          expression: `cycle(${mask},${mode},${id},${back})`,
          actual: Number(cycleTarget(visibleSessions, id, back) ?? -1),
        });
  }
}
// Render one batch. Rechecking the full module per expression is costly.
const checks = cases.map(
  ({ expression, actual }) => `(${expression} == ${actual})`,
);
const output = quint(
  "repl",
  "-q",
  "--backend=typescript",
  "-r",
  file + "::Inbox",
  "[" + checks.join(",") + "]",
);
const results = z
  .array(z.boolean())
  .length(cases.length)
  .parse(JSON.parse(output));
cases.forEach(({ expression }, index) => assert.ok(results[index], expression));
