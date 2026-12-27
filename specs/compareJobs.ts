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
  { expression: "screenshotStable(false)", actual: true },
  { expression: "screenshotStable(true)", actual: false },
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
  const path = "output/capture.png";
  const target = "a".repeat(40);
  const png = (version: number) => ({
    status: "saved" as const,
    width: 1,
    height: 1,
    png: Uint8Array.of(version),
  });
  for (const [index, state] of outcomes.entries())
    for (const approved of flags)
      for (const absent of flags)
        for (const sameCheckout of flags)
          for (const validPng of flags)
            for (const expired of flags) {
              const child = `screenshot-${cases.length}`;
              const session = (id: string) => ({
                id,
                name: id,
                repo: "repo",
                cwd: id,
                base: "base",
                state: "running" as const,
                archived: 0,
              });
              store.add(session(child));
              const compare = store.db
                .prepare(`INSERT INTO job_comparisons(child,source,batch,side,target,command,created)
                VALUES(?,?,?,?,?,'test',0)`);
              compare.run(child, child, child, 1, target);
              const request = store.db.prepare(
                `INSERT INTO job_comparison_screenshots(child,path,status) VALUES(?,?,?)`,
              );
              if (approved) request.run(child, path, "requested");
              const sibling = child + "-other-side";
              store.add(session(sibling));
              compare.run(sibling, child, child, 0, target);
              if (expired) request.run(sibling, path, "expired");
              const actualCapture = store.db.prepare(
                "SELECT png FROM job_comparison_screenshots WHERE child=?",
              );
              const evidence = {
                command: "test",
                revision: sameCheckout ? target : "b".repeat(40),
                locations: [],
              };
              const capture = !absent
                ? { status: "exists" as const }
                : validPng
                  ? png(1)
                  : { status: "invalid" as const };
              store.finish(child, state, [], undefined, undefined, evidence, {
                batch: child,
                path,
                capture,
              });
              const first = actualCapture.get(child)?.png;
              cases.push({
                expression: `saveScreenshot(true,${approved},${absent},${index + 1},${sameCheckout},${validPng},${expired})`,
                actual: first instanceof Uint8Array && first[0] === 1,
              });
              store.transition(child, "start");
              store.finish(
                child,
                "completed",
                [],
                undefined,
                undefined,
                { ...evidence, revision: target },
                { batch: child, path, capture: png(2) },
              );
              const later = actualCapture.get(child)?.png;
              cases.push({
                expression: `screenshotTerminal(${index + 1},${first instanceof Uint8Array ? 1 : 0},2,false)`,
                actual: later instanceof Uint8Array ? later[0] : 0,
              });
            }
} finally {
  store.db.close();
}
const output = quintLines(
  file + "::CompareJobs",
  ...cases.map((row) => row.expression),
);
assert.equal(cases.length, 285);
process.stdout.write(`比較の実装照合 ${cases.length} 通り\n`);
assert.equal(output.length, cases.length);
cases.forEach(({ expression, actual }, i) =>
  assert.equal(output[i], String(actual), expression),
);
