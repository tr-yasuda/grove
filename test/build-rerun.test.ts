import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi, type TestContext } from "vitest";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const buildTest = { timeout: 30000, skip: process.platform === "win32" };

async function setup({ onTestFinished }: TestContext, notify = () => {}) {
  const directory = mkdtempSync(join(tmpdir(), "grove-build-rerun-"));
  const repo = join(directory, "repo");
  const database = join(directory, "state.sqlite");
  let service = new Service(database, notify);
  onTestFinished(async () => {
    try {
      await service.shutdown();
    } finally {
      service.store.db.close();
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    }
  });
  vi.stubEnv("ADE_WORKTREES", join(directory, "trees"));
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, "Makefile"), "all:\n\t@cat input.txt >> runs.txt\n");
  writeFileSync(join(repo, "input.txt"), "最初の版\n");
  git("add", "Makefile", "input.txt");
  git(...testGitIdentity, "commit", "-qm", "base");
  const { id, cwd } = await service.api.create(repo, "Build");
  const job = (await service.api.jobs(id)).find(
    ({ command }) => command === "make all",
  );
  assert.ok(job);
  service.api.run(id, "", [], job.key);
  const waitForIdle = () =>
    vi.waitFor(() => assert(!service.tasks.has(id)), { timeout: 10000 });
  await waitForIdle();
  const results = () =>
    service.api.detail(id).events.filter((event) => event.jobResult);
  const [original] = results();
  assert.equal(original.jobResult?.state, "completed");

  return {
    id,
    cwd,
    repo,
    job,
    original,
    results,
    waitForIdle,
    runs: () => readFileSync(join(cwd, "runs.txt"), "utf8"),
    get service() {
      return service;
    },
    async restart() {
      await service.shutdown();
      service.store.db.close();
      service = new Service(database, notify);
    },
  };
}

test(
  "再起動後に履歴のタスクを選び、現在の作業ツリーで別の実行結果を記録する",
  buildTest,
  async (context) => {
    const fixture = await setup(context);
    const { id, cwd, job, results, waitForIdle, runs } = fixture;
    await fixture.restart();
    const { api } = fixture.service;
    const [original] = results();
    assert.equal(original.jobResult?.taskKey, job.key);
    writeFileSync(join(cwd, "input.txt"), "現在の版\n");
    const preview = await api.previewTaskRerun(id, original.seq);
    assert.ok(preview);
    assert.equal(preview.cwd, cwd);
    assert.equal(preview.job.command, "make all");
    assert.equal(preview.job.key, job.key);
    assert.notEqual(preview.tree, original.jobResult?.revision);
    assert.equal(runs(), "最初の版\n");

    api.rerunTask(id, original.seq, preview.job.key, preview.tree);
    await waitForIdle();
    assert.equal(runs(), "最初の版\n現在の版\n");
    const [retained, rerun] = results();
    assert.equal(results().length, 2);
    assert.deepEqual(retained, original);
    assert.equal(rerun.jobResult?.state, "completed");
    assert.equal(rerun.jobResult?.revision, preview.tree);
    assert.equal(rerun.jobResult?.taskKey, job.key);
  },
);

test(
  "アーカイブ済みまたは実行中のセッションでは確認を開けず、開いていた確認からも実行できない",
  buildTest,
  async (context) => {
    const { id, original, service, runs, waitForIdle } = await setup(context);
    const { api } = service;
    const preview = await api.previewTaskRerun(id, original.seq);
    assert.ok(preview);
    const start = () =>
      api.rerunTask(id, original.seq, preview.job.key, preview.tree);
    api.archive(id, true);
    await assert.rejects(
      () => api.previewTaskRerun(id, original.seq),
      /アーカイブ/,
    );
    assert.throws(start, /アーカイブ/);
    assert.equal(runs(), "最初の版\n");

    api.archive(id, false);
    start();
    assert.throws(start, /実行中/);
    await assert.rejects(
      () => api.previewTaskRerun(id, original.seq),
      /実行中/,
    );
    await waitForIdle();
    assert.equal(runs(), "最初の版\n最初の版\n");
  },
);

test(
  "キーのない旧履歴、別セッションの履歴、履歴と違うキーからは起動しない",
  buildTest,
  async (context) => {
    const fixture = await setup(context);
    const { id, repo, original, job, runs } = fixture;
    assert.ok(original.jobResult);
    const { taskKey, ...legacy } = original.jobResult;
    assert.equal(taskKey, job.key);
    const legacySequence = fixture.service.store.log(
      id,
      "jobResult",
      JSON.stringify(legacy),
    );
    await fixture.restart();
    const { api } = fixture.service;
    const { id: other } = await api.create(repo, "Another session");
    const preview = await api.previewTaskRerun(id, original.seq);
    assert.ok(preview);
    assert.deepEqual(
      api.detail(id).events.find(({ seq }) => seq === legacySequence)
        ?.jobResult,
      legacy,
    );
    await assert.rejects(
      () => api.previewTaskRerun(id, legacySequence),
      /再実行できません/,
    );
    await assert.rejects(
      () => api.previewTaskRerun(other, original.seq),
      /再実行できません/,
    );
    assert.throws(
      () => api.rerunTask(id, legacySequence, job.key, preview.tree),
      /再実行できません/,
    );
    assert.throws(
      () => api.rerunTask(other, original.seq, job.key, preview.tree),
      /再実行できません/,
    );
    const anotherJob = (await api.jobs(id)).find(
      ({ command }) => command === "make test",
    );
    assert.ok(anotherJob);
    assert.throws(
      () => api.rerunTask(id, original.seq, anotherJob.key, preview.tree),
      /確認した内容と一致しません/,
    );
    assert.equal(runs(), "最初の版\n");
    assert.equal(fixture.service.tasks.size, 0);
  },
);

test(
  "開始時のスナップショット後に作業ツリーが変わるとプロセスを起動しない",
  buildTest,
  async (context) => {
    let changeAfterCheckpoint: (() => void) | undefined;
    const { cwd, id, original, service, runs, results, waitForIdle } =
      await setup(context, () => changeAfterCheckpoint?.());
    const { api } = service;
    const preview = await api.previewTaskRerun(id, original.seq);
    assert.ok(preview);
    const beforeCount = () =>
      api.detail(id).points.filter(({ label }) => label === "Before").length;
    const checkpoints = beforeCount();
    changeAfterCheckpoint = () => {
      if (beforeCount() === checkpoints) return;
      writeFileSync(join(cwd, "input.txt"), "確認後に変更\n");
      changeAfterCheckpoint = undefined;
    };

    api.rerunTask(id, original.seq, preview.job.key, preview.tree);
    await waitForIdle();
    assert.equal(changeAfterCheckpoint, undefined);
    assert.equal(runs(), "最初の版\n");
    assert.equal(results().length, 1);
    assert.equal(service.store.get(id).state, "failed");
    assert.ok(
      api
        .detail(id)
        .events.some(
          ({ kind, text }) =>
            kind === "taskRerunTreeChanged" &&
            text.includes("開始版が変わったため実行しませんでした"),
        ),
    );
  },
);

test(
  "作業ツリーから削除したタスクは履歴から確認を開けない",
  buildTest,
  async (context) => {
    const { cwd, id, original, service, runs } = await setup(context);
    rmSync(join(cwd, "Makefile"));
    assert.equal(
      await service.api.previewTaskRerun(id, original.seq),
      undefined,
    );
    assert.equal(runs(), "最初の版\n");
    assert.equal(service.tasks.size, 0);
  },
);
