import assert from "node:assert/strict";
import { reviewAllowed } from "../src/modules/candidates/policy.ts";
import { logger } from "../src/platform/logger.ts";
import { quint } from "./quintCli.ts";

const spec = "specs/Candidates.qnt";
quint("typecheck", spec);
quint(
  "run",
  spec,
  "--backend=typescript",
  "--invariant=safe",
  "--max-steps=30",
  "--max-samples=100",
  "--seed=42",
  "--verbosity=1",
);
const cases = [];
for (const archived of [true, false])
  for (const busy of [true, false])
    for (const current of [0, 1, 2])
      for (const requested of [1, 2])
        for (const reviewed of [0, 1, 2]) {
          const expression =
            "allowed(" +
            [archived, busy, current, requested, reviewed].join(",") +
            ")";
          const actual = reviewAllowed(
            archived,
            busy,
            current ? String(current) : undefined,
            String(requested),
            reviewed ? String(reviewed) : null,
          );
          cases.push({ expression, actual });
        }
const outputs = quint(
  "repl",
  "-q",
  "--backend=typescript",
  "-r",
  spec + "::Candidates",
  ...cases.map((row) => row.expression),
)
  .trim()
  .split(/\r?\n/);
assert.equal(outputs.length, 72);
cases.forEach(({ expression, actual }, index) =>
  assert.equal(outputs[index], String(actual), expression),
);
logger.info("独立レビューの実行可否を全72通りで照合");
