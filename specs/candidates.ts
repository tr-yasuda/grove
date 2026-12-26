import assert from "node:assert/strict";
import { reviewAllowed } from "../src/modules/candidates/policy.ts";
import { prepareTurn } from "../src/modules/execution/prepareTurn.ts";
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
assert.equal(cases.length, 72);
const flags = [true, false];
for (const requested of [1, 2])
  for (const current of [0, 1, 2])
    for (const owned of flags)
      for (const sameDir of flags)
        for (const cancelled of flags) {
          let stopped = false;
          let actual = false;
          const refused = Error("送信不可");
          try {
            const commit = await prepareTurn(
              String(requested),
              async () => {
                if (!owned) throw refused;
                return String(current);
              },
              async () => {
                if (!sameDir) throw refused;
              },
              () => {
                if (stopped) throw refused;
              },
            );
            stopped = cancelled;
            commit();
            actual = true;
          } catch (error) {
            if (error !== refused) assert.match(String(error), /開始版/);
          }
          cases.push({
            expression:
              "dispatch(" +
              [requested, current, owned, sameDir, cancelled].join(",") +
              ")",
            actual,
          });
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
assert.equal(outputs.length, 120);
cases.forEach(({ expression, actual }, index) =>
  assert.equal(outputs[index], String(actual), expression),
);
logger.info("独立レビューの受付72通りと初期化後の送信48通りを照合");
