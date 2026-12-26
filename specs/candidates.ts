import assert from "node:assert/strict";
import { reviewAllowed } from "../src/modules/candidates/policy.ts";
import { prepareTurn } from "../src/modules/execution/prepareTurn.ts";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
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
            await prepareTurn(
              String(requested),
              async (use) => {
                if (!owned) throw refused;
                await use(String(current));
              },
              async () => {
                if (!sameDir) throw refused;
                stopped = cancelled;
              },
              () => {
                if (stopped) throw refused;
              },
              () => {
                actual = true;
              },
            );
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
// 実際の作業先キューで、保存が起動より先に入る反例も再生する。
for (const save of flags)
  for (const releaseEarly of flags) {
    let changed = false;
    let observed: boolean | undefined;
    let pending: Promise<void> | undefined;
    await prepareTurn(
      "before",
      async (use) => {
        if (releaseEarly) {
          const tree = await withWorktreeLock(
            "candidate",
            async () => "before",
          );
          return use(tree);
        }
        return withWorktreeLock("candidate", () => use("before"));
      },
      async () => {
        if (save)
          pending = withWorktreeLock("candidate", async () => {
            changed = true;
          });
        await Promise.resolve();
      },
      () => {},
      () => {
        observed = changed;
      },
    );
    await pending;
    assert.equal(changed, save);
    assert.notEqual(observed, undefined);
    cases.push({
      expression: `changedBeforeDispatch(${save},${releaseEarly})`,
      actual: observed,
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
assert.equal(outputs.length, 124);
cases.forEach(({ expression, actual }, index) =>
  assert.equal(outputs[index], String(actual), expression),
);
logger.info(
  "独立レビューの受付72通り、初期化後の送信48通り、保存との競合4通りを照合",
);
