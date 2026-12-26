import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalJob } from "../src/modules/build/LocalJob.ts";
import { jobs } from "../src/modules/build/jobs.ts";
import {
  assertExpectedTree,
  prepareTurn,
} from "../src/modules/execution/prepareTurn.ts";
import { Store } from "../src/store.ts";
import { comparisonAllowed } from "../src/modules/build/comparisons.ts";
import { typecheckQuint, quintLines } from "./quintCli.ts";
const file = "specs/CompareJobs.qnt";
typecheckQuint(file);
const cases: { expression: string; actual: boolean | number }[] = [
  { expression: "stable(false)", actual: true },
  { expression: "stable(true)", actual: false },
];
const flags = [true, false];
for (const different of flags)
  for (const ready of flags)
    for (const first of flags)
      for (const second of flags) {
        cases.push({
          expression: `allowed(${different},${ready},${first},${second})`,
          actual: comparisonAllowed(
            "a",
            different ? "b" : "a",
            ready,
            first,
            second,
          ),
        });
      }
// コマンド記録に到達した時点で停止し、外部コマンドは起動しない。
const cwd = mkdtempSync(join(tmpdir(), "grove-job-spec-"));
try {
  const manifest = join(cwd, "package.json");
  const scripts = JSON.stringify({ scripts: { test: "echo test" } });
  writeFileSync(manifest, scripts);
  const [job] = await jobs(cwd);
  for (const startTree of flags)
    for (const finalTree of flags)
      for (const owned of flags)
        for (const sameDir of flags)
          for (const stopped of flags)
            for (const sameTask of flags) {
              writeFileSync(manifest, scripts);
              const launched = Error("起動直前");
              const refused = Error("作業先不一致");
              const task = new LocalJob(cwd, job.key, () => {
                throw launched;
              });
              let cancelled = false;
              let actual = false;
              try {
                assertExpectedTree(startTree ? "A" : "B", "A");
                await task.run(
                  async () => {
                    if (!owned) throw refused;
                  },
                  () => undefined,
                  (dispatch, discover) =>
                    prepareTurn(
                      "A",
                      async (use) => {
                        if (!owned) throw refused;
                        if (!sameTask)
                          writeFileSync(
                            manifest,
                            JSON.stringify({
                              scripts: { test: "echo changed" },
                            }),
                          );
                        await discover();
                        await use(finalTree ? "A" : "B");
                      },
                      async () => {
                        if (!sameDir) throw refused;
                        cancelled = stopped;
                      },
                      () => {
                        if (cancelled) throw refused;
                      },
                      dispatch,
                    ),
                );
                assert.fail("起動判定を確認できませんでした");
              } catch (error) {
                if (error === launched) actual = true;
                else if (error !== refused)
                  assert.match(String(error), /開始版|タスクの定義/);
              }
              cases.push({
                expression: `launch(${startTree},${finalTree},${owned},${sameDir},${stopped},${sameTask})`,
                actual,
              });
            }
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
const store = new Store(":memory:");
const outcomes = ["completed", "failed", "interrupted"] as const;
try {
  for (const [left, first] of outcomes.entries())
    for (const [right, later] of outcomes.entries()) {
      const child = String(left) + right;
      store.add({
        id: child,
        name: child,
        repo: "repo",
        cwd: child,
        base: "base",
        state: "running",
        archived: 0,
      });
      store.db
        .prepare(
          "INSERT INTO job_comparisons(child,source,batch,side,target,command,created) VALUES(?,?,?,0,'tree','test',0)",
        )
        .run(child, child, child);
      const sequence = store.log(child, "output", "first");
      store.finish(child, first, []);
      store.transition(child, "start");
      store.log(child, "output", "later");
      store.finish(child, later, []);
      const row = store.db
        .prepare("SELECT state,ceiling FROM job_comparisons WHERE child=?")
        .get(child);
      assert.equal(row?.ceiling, sequence);
      cases.push({
        expression: `finish(finish(0,${left + 1},false),${right + 1},false)`,
        actual: 1 + outcomes.findIndex((state) => state === row?.state),
      });
    }
} finally {
  store.db.close();
}
const output = quintLines(
  file + "::CompareJobs",
  ...cases.map((row) => row.expression),
);
assert.equal(cases.length, 91);
assert.equal(output.length, cases.length);
cases.forEach(({ expression, actual }, i) =>
  assert.equal(output[i], String(actual), expression),
);
