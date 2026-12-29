import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

async function setup(script: string) {
  const directory = mkdtempSync(join(tmpdir(), "grove-karma-service-"));
  const repo = join(directory, "repo");
  const database = join(directory, "profile.sqlite");
  const service = new Service(database, () => {});
  onTestFinished(async () => {
    try {
      await service.shutdown();
    } finally {
      service.store.db.close();
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    }
  });
  vi.stubEnv("ADE_WORKTREES", join(directory, "worktrees"));
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  writeFileSync(
    join(repo, "package.json"),
    JSON.stringify({ scripts: { "test:browser": "node test.cjs" } }),
  );
  writeFileSync(
    join(repo, "test.cjs"),
    `const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const output = process.env.GROVE_KARMA_JUNIT_DIR;
${script}`,
  );
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  const session = await service.api.create(repo, "Karma");
  const [job] = await service.api.jobs(session.id);
  assert.equal(job.command, "npm run test:browser");
  const waitForIdle = () =>
    vi.waitFor(() => assert(!service.tasks.has(session.id)), {
      timeout: 10000,
    });
  const results = () =>
    service.api.detail(session.id).events.filter((event) => event.jobResult);
  return { database, service, session, job, waitForIdle, results };
}

test("選んだタスクの今回の JUnit を実行履歴に対応づけ、再起動後は集計を表示する", async () => {
  const { database, service, session, job, waitForIdle, results } = await setup(
    `if (output) writeFileSync(join(output, "TESTS-Chrome_Headless.xml"),
      '<testsuite name="Chrome Headless" tests="1" failures="0" errors="0"><testcase name="renders" classname="Invoice"/></testsuite>');`,
  );
  service.api.runKarmaTask(session.id, job.key);
  await waitForIdle();
  const [entry] = results();
  assert.equal(entry?.jobResult?.state, "completed");
  expect(entry?.jobResult?.karma).toMatchObject({
    status: "passed",
    passed: 1,
    failed: 0,
    skipped: 0,
    errors: 0,
  });
  const report = entry.jobResult?.karma;
  assert.ok(report && "runId" in report && report.runId);
  expect(service.api.detail(session.id).karmaRunIds).toEqual([report.runId]);
  await service.shutdown();
  const reopened = new Service(database, () => {});
  try {
    const detail = reopened.api.detail(session.id);
    expect(
      detail.events.find((candidate) => candidate.seq === entry.seq)?.jobResult,
    ).toEqual(entry.jobResult);
    expect(detail.karmaRunIds).toBeUndefined();
    expect(reopened.api.karmaResult(session.id, report.runId)).toBeUndefined();
  } finally {
    await reopened.shutdown();
    reopened.store.db.close();
  }
});

test.each([0, 1])(
  "終了コード %i でも JUnit の失敗を同じ実行に記録する",
  async (exitCode) => {
    const { service, session, job, waitForIdle, results } = await setup(
      `if (output) writeFileSync(join(output, "TESTS-Chrome_Headless.xml"),
        '<testsuite name="Chrome Headless" tests="2" failures="1" errors="0"><testcase name="rejects" classname="Invoice"><failure>expected 1 to equal 2</failure></testcase><testcase name="renders" classname="Invoice"/></testsuite>');
      process.exitCode = ${exitCode};`,
    );
    service.api.runKarmaTask(session.id, job.key);
    await waitForIdle();
    const [entry] = results();
    assert.equal(entry?.jobResult?.state, "failed");
    expect(entry?.jobResult?.karma).toMatchObject({
      status: "testsFailed",
      passed: 1,
      failed: 1,
      skipped: 0,
      errors: 0,
    });
  },
);

test("テスト詳細は今回の実行と同じセッションでだけ読め、アーカイブ後に消える", async () => {
  const { service, session, job, waitForIdle, results } = await setup(
    `if (output) {
      writeFileSync("report-directory.txt", output);
      writeFileSync(join(output, "TESTS-Chrome_Headless.xml"),
        '<testsuite tests="1" failures="1" errors="0"><testcase name="PRIVATE-NAME"><failure>PRIVATE-ASSERTION</failure></testcase></testsuite>');
    }`,
  );
  const other = await service.api.create(session.repo, "Other worktree");
  service.api.runKarmaTask(session.id, job.key);
  await waitForIdle();
  const [entry] = results();
  const report = entry?.jobResult?.karma;
  assert.ok(report && "runId" in report && report.runId);
  const output = readFileSync(
    join(session.cwd, "report-directory.txt"),
    "utf8",
  );
  expect(existsSync(output)).toBe(false);
  expect(entry.text).not.toContain("PRIVATE-");
  expect(service.api.karmaResult(session.id, report.runId)).toMatchObject([
    { name: "PRIVATE-NAME", details: [{ trace: "PRIVATE-ASSERTION" }] },
  ]);
  expect(service.api.karmaResult(other.id, report.runId)).toBeUndefined();
  expect(service.api.detail(session.id).karmaRunIds).toEqual([report.runId]);
  expect(service.api.detail(other.id).karmaRunIds).toBeUndefined();
  expect(
    service.api.karmaResult(session.id, "eb175cb1-d039-4ae2-a898-062aa54e7732"),
  ).toBeUndefined();

  service.api.archive(session.id, true);
  expect(service.api.detail(session.id).karmaRunIds).toBeUndefined();
  expect(service.api.karmaResult(session.id, report.runId)).toBeUndefined();
  service.api.archive(session.id, false);
  expect(service.api.karmaResult(session.id, report.runId)).toBeUndefined();
  expect(results()[0].jobResult?.karma).toEqual(report);
});

test("中断前に書かれた完全な XML を取り込まず一時ファイルを片付ける", async () => {
  const { service, session, job, waitForIdle, results } = await setup(
    `if (output) {
      writeFileSync(join(output, "TESTS-Chrome_Headless.xml"),
        '<testsuite tests="1" failures="0" errors="0"><testcase name="not accepted"/></testsuite>');
      writeFileSync("report-directory.txt", output);
      setTimeout(() => {}, 10000);
    }`,
  );
  service.api.runKarmaTask(session.id, job.key);
  const marker = join(session.cwd, "report-directory.txt");
  await vi.waitFor(() => assert.ok(existsSync(marker)));
  service.api.interrupt(session.id);
  await waitForIdle();
  const [entry] = results();
  expect(entry?.jobResult).toMatchObject({
    state: "interrupted",
    karma: { status: "interrupted" },
  });
  expect(existsSync(readFileSync(marker, "utf8"))).toBe(false);
});

test("XML の取り込みは指定しない通常タスクや別種のタスクに広がらない", async () => {
  const { service, session, job, waitForIdle, results } = await setup(
    `if (output) process.exitCode = 41;`,
  );
  writeFileSync(
    join(session.cwd, "Makefile"),
    "all:\n\t@touch wrong-task-ran\n",
  );
  vi.stubEnv("GROVE_KARMA_JUNIT_DIR", "/outside-grove-output");
  service.api.run(session.id, "", [], job.key);
  await waitForIdle();
  expect(results()[0]?.jobResult).toMatchObject({ state: "completed" });
  expect(results()[0]?.jobResult?.karma).toBeUndefined();

  const [make] = (await service.api.jobs(session.id)).filter(
    ({ command }) => command === "make all",
  );
  assert.ok(make);
  service.api.runKarmaTask(session.id, make.key);
  await waitForIdle();
  expect(existsSync(join(session.cwd, "wrong-task-ran"))).toBe(false);
  expect(results()).toHaveLength(1);
});

test("履歴から確認した Karma タスクを次の出力先で再実行する", async () => {
  const { service, session, job, waitForIdle, results } = await setup(
    `if (output) {
      writeFileSync("report-directory.txt", output);
      writeFileSync(join(output, "TESTS-Chrome_Headless.xml"),
        '<testsuite tests="1" failures="0" errors="0"><testcase name="renders"/></testsuite>');
    }`,
  );
  service.api.runKarmaTask(session.id, job.key);
  await waitForIdle();
  const [first] = results();
  const firstOutput = readFileSync(
    join(session.cwd, "report-directory.txt"),
    "utf8",
  );
  const preview = await service.api.previewTaskRerun(session.id, first.seq);
  assert.ok(preview?.karma);
  service.api.rerunTask(session.id, first.seq, preview.job.key, preview.tree);
  await waitForIdle();
  const [retained, second] = results();
  expect(retained).toEqual(first);
  expect(second?.jobResult?.karma).toMatchObject({
    status: "passed",
    passed: 1,
  });
  expect(second?.jobResult?.karma).not.toEqual(first.jobResult?.karma);
  expect(
    readFileSync(join(session.cwd, "report-directory.txt"), "utf8"),
  ).not.toBe(firstOutput);
});

test("今回の XML がないタスクの履歴に作業ツリーの旧レポートを取り込まない", async () => {
  const { service, session, job, waitForIdle, results } = await setup(
    `writeFileSync("TESTS-Previous.xml",
      '<testsuite tests="1" failures="0" errors="0"><testcase name="stale"/></testsuite>');`,
  );
  service.api.runKarmaTask(session.id, job.key);
  await waitForIdle();
  expect(results()[0]?.jobResult).toMatchObject({
    state: "failed",
    karma: { status: "missing" },
  });
  expect(existsSync(join(session.cwd, "TESTS-Previous.xml"))).toBe(true);
});
