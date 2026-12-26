import assert from "node:assert/strict";
import { z } from "zod";
import { Store } from "../src/store.ts";
import { taskRerunApi } from "../src/modules/build/rerun.ts";
import { TurnCoordinator } from "../src/modules/execution/TurnCoordinator.ts";
import { jobRevision } from "../ui/features/build/jobRevision.ts";
import { typecheckQuint, quintLines } from "./quintCli.ts";

const file = "specs/JobResults.qnt";
typecheckQuint(file);
const [normal, faulty, ...rows] = quintLines(
  file + "::JobResults",
  "safe(false)",
  "safe(true)",
  "cases",
);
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

const store = new Store(":memory:");
const turns = new TurnCoordinator(store, () => {});
const rerunKey = "c".repeat(64);
const confirmedTree = "b".repeat(40);
const rerunCases: { expression: string; accepted: boolean }[] = [];
try {
  for (const id of ["source", "other"])
    store.add({
      id,
      name: id,
      repo: "repo",
      cwd: id,
      base: "base",
      state: "ready",
      archived: 0,
    });
  const previousResult = (hasKey: boolean) =>
    store.log(
      "source",
      "jobResult",
      JSON.stringify({
        state: "completed",
        command: "make test",
        revision: "a".repeat(40),
        locations: [],
        ...(hasKey && { taskKey: rerunKey }),
      }),
    );
  const legacySequence = previousResult(false);
  const currentSequence = previousResult(true);
  for (const sameSession of [false, true])
    for (const hasKey of [false, true])
      for (const confirmedKey of [false, true])
        for (const idle of [false, true]) {
          const id = sameSession ? "source" : "other";
          const sequence = hasKey ? currentSequence : legacySequence;
          const key = confirmedKey ? rerunKey : "d".repeat(64);
          store.state(id, idle ? "ready" : "waiting");
          let accepted = false;
          const api = taskRerunApi(
            store,
            (sessionId) => turns.requireIdleSession(sessionId),
            (sessionId, taskKey, tree) => {
              turns.requireIdleSession(sessionId);
              assert.equal(sessionId, id);
              assert.equal(taskKey, rerunKey);
              assert.equal(tree, confirmedTree);
              accepted = true;
            },
          );
          try {
            api.rerunTask(id, sequence, key, confirmedTree);
          } catch (error) {
            assert.match(String(error), /再実行できません|確認した内容|実行中/);
          }
          rerunCases.push({
            expression: `rerunAllowed(${sameSession},${hasKey},${confirmedKey},${idle})`,
            accepted,
          });
        }
} finally {
  store.db.close();
}
const rerunOutputs = quintLines(
  file + "::JobResults",
  ...rerunCases.map(({ expression }) => expression),
);
assert.equal(rerunCases.length, 16);
assert.equal(rerunOutputs.length, rerunCases.length);
rerunCases.forEach(({ expression, accepted }, index) =>
  assert.equal(rerunOutputs[index], String(accepted), expression),
);
