import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, vi, type TestContext } from "vitest";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { pinnedPnpm, pnpmManagerLock } from "./fixtures/pnpmProject.ts";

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

test(
  "ルートと同名のタスクをサブディレクトリで選ぶと、その作業先だけで実行する",
  buildTest,
  async (context) => {
    const { cwd, id, service, job, results, waitForIdle, runs } =
      await setup(context);
    const modulePath = "packages/api";
    const directory = join(cwd, modulePath);
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "Makefile"),
      "all:\n\t@cat input.txt >> module-runs.txt\n",
    );
    writeFileSync(join(directory, "input.txt"), "API の版\n");
    const moduleJob = (await service.api.jobs(id)).find(
      ({ command, modulePath: path }) =>
        command === "make all" && path === modulePath,
    );
    assert.ok(moduleJob, "packages/api の make all を選べる");
    assert.notEqual(moduleJob.key, job.key);
    assert.ok(moduleJob.moduleVersion);
    service.api.runModuleTask(id, moduleJob.key, moduleJob.moduleVersion);
    await waitForIdle();

    assert.equal(runs(), "最初の版\n");
    assert.equal(existsSync(join(cwd, "module-runs.txt")), false);
    assert.equal(
      readFileSync(join(directory, "module-runs.txt"), "utf8"),
      "API の版\n",
    );
    assert.equal(results().at(-1)?.jobResult?.state, "completed");
    assert.equal(results().at(-1)?.jobResult?.taskKey, moduleJob.key);
  },
);

test(
  "同名のモジュールが残っていても、履歴は実行済みの作業先だけを再実行する",
  buildTest,
  async (context) => {
    const fixture = await setup(context);
    const { cwd, id, results, waitForIdle } = fixture;
    const apiDirectory = join(cwd, "packages/api");
    const webDirectory = join(cwd, "packages/web");
    for (const directory of [apiDirectory, webDirectory]) {
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        join(directory, "Makefile"),
        "all:\n\t@cat input.txt >> module-runs.txt\n",
      );
      writeFileSync(join(directory, "input.txt"), "最初の版\n");
    }
    const apiJob = (await fixture.service.api.jobs(id)).find(
      (job) => job.modulePath === "packages/api" && job.command === "make all",
    );
    assert.ok(apiJob);
    assert.ok(apiJob.moduleVersion);
    fixture.service.api.runModuleTask(id, apiJob.key, apiJob.moduleVersion);
    await waitForIdle();
    const original = results().at(-1);
    assert.ok(original?.jobResult);
    assert.equal(original.jobResult.taskKey, apiJob.key);

    await fixture.restart();
    const { api } = fixture.service;
    const preview = await api.previewTaskRerun(id, original.seq);
    assert.equal(preview?.job.modulePath, "packages/api");
    assert.ok(preview?.job.moduleVersion);
    api.rerunTask(
      id,
      original.seq,
      preview.job.key,
      preview.tree,
      preview.job.moduleVersion,
    );
    await waitForIdle();
    assert.equal(
      readFileSync(join(apiDirectory, "module-runs.txt"), "utf8"),
      "最初の版\n最初の版\n",
    );
    assert.equal(existsSync(join(webDirectory, "module-runs.txt")), false);

    rmSync(join(apiDirectory, "Makefile"));
    assert.equal(await api.previewTaskRerun(id, original.seq), undefined);
    assert.ok(
      (await api.jobs(id)).some((job) => job.modulePath === "packages/web"),
    );
  },
);

test(
  "選択後に同じパスへ別のモジュールを置くと実行しない",
  buildTest,
  async (context) => {
    const { cwd, id, service, waitForIdle } = await setup(context);
    const modulePath = "packages/api";
    const directory = join(cwd, modulePath);
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "Makefile"),
      "all:\n\t@touch module-runs.txt\n",
    );
    const job = (await service.api.jobs(id)).find(
      (job) => job.modulePath === modulePath && job.command === "make all",
    );
    assert.ok(job?.moduleVersion);
    renameSync(directory, join(cwd, "previous-api"));
    mkdirSync(directory);
    writeFileSync(
      join(directory, "Makefile"),
      "all:\n\t@touch module-runs.txt\n",
    );

    service.api.runModuleTask(id, job.key, job.moduleVersion);
    await waitForIdle();
    assert.equal(service.store.get(id).state, "failed");
    assert.ok(
      service.api
        .detail(id)
        .events.some(
          ({ kind, text }) =>
            kind === "taskModuleChanged" && text.includes("もう一度選択"),
        ),
    );
    assert.equal(existsSync(join(directory, "module-runs.txt")), false);
    assert.equal(
      existsSync(join(cwd, "previous-api", "module-runs.txt")),
      false,
    );
  },
);

test(
  "起動直前にビルド定義がリンクへ変わった場合は外のファイルを読み込まない",
  buildTest,
  async (context) => {
    let replaceDefinition: (() => void) | undefined;
    const { cwd, repo, id, service, waitForIdle } = await setup(context, () =>
      replaceDefinition?.(),
    );
    const directory = join(cwd, "packages/api");
    const makefile = join(directory, "Makefile");
    const external = join(repo, "outside.mk");
    mkdirSync(directory, { recursive: true });
    writeFileSync(makefile, "all:\n\t@touch intended.txt\n");
    writeFileSync(external, "all:\n\t@touch linked.txt\n");
    const job = (await service.api.jobs(id)).find(
      (job) => job.modulePath === "packages/api" && job.command === "make all",
    );
    assert.ok(job?.moduleVersion);
    replaceDefinition = () => {
      if (
        !service.api
          .detail(id)
          .events.some(
            ({ kind, text }) =>
              kind === "command" && text === "packages/api · make all",
          )
      )
        return;
      replaceDefinition = undefined;
      rmSync(makefile);
      symlinkSync(external, makefile);
    };
    service.api.runModuleTask(id, job.key, job.moduleVersion);
    await waitForIdle();
    assert.equal(replaceDefinition, undefined);
    assert.equal(service.store.get(id).state, "failed");
    assert.equal(existsSync(join(directory, "intended.txt")), false);
    assert.equal(existsSync(join(directory, "linked.txt")), false);
    assert.equal(
      (await service.api.jobs(id)).some(
        (job) => job.modulePath === "packages/api",
      ),
      false,
    );
  },
);

test(
  "子のパッケージで親ワークスペースと同じ pnpm を使い、子のスクリプトだけを実行する",
  buildTest,
  async (context) => {
    const { cwd, id, service, waitForIdle } = await setup(context);
    const directory = join(cwd, "packages/api");
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(cwd, "pnpm-workspace.yaml"),
      "packages:\n  - packages/*\n",
    );
    writeFileSync(
      join(cwd, "package.json"),
      JSON.stringify({
        packageManager: pinnedPnpm,
        scripts: { check: "touch root-ran" },
      }),
    );
    writeFileSync(join(cwd, "pnpm-lock.yaml"), pnpmManagerLock);
    writeFileSync(
      join(directory, "package.json"),
      JSON.stringify({
        name: "api",
        scripts: { check: "printf api > module-runs.txt" },
      }),
    );
    const job = (await service.api.jobs(id)).find(
      (job) =>
        job.modulePath === "packages/api" && job.command === "pnpm run check",
    );
    assert.ok(job?.moduleVersion);
    service.api.runModuleTask(id, job.key, job.moduleVersion);
    await waitForIdle();
    assert.equal(service.store.get(id).state, "completed");
    assert.equal(
      readFileSync(join(directory, "module-runs.txt"), "utf8"),
      "api",
    );
    assert.equal(existsSync(join(cwd, "root-ran")), false);
  },
);

test(
  "読めないか大きすぎる package.json があっても他の作業先のタスクを選べる",
  buildTest,
  async (context) => {
    const { cwd, id, service } = await setup(context);
    writeFileSync(join(cwd, "package.json"), Buffer.from([0xff]));
    const invalid = join(cwd, "packages/large");
    const valid = join(cwd, "packages/api");
    mkdirSync(invalid, { recursive: true });
    mkdirSync(valid, { recursive: true });
    writeFileSync(join(invalid, "package.json"), "");
    truncateSync(join(invalid, "package.json"), 8 * 1024 * 1024 + 1);
    writeFileSync(join(invalid, "Makefile"), "all:\n\t@true\n");
    writeFileSync(
      join(valid, "package.json"),
      JSON.stringify({ scripts: { test: "echo api" } }),
    );

    const jobs = await service.api.jobs(id);
    assert.ok(
      jobs.some((job) => !job.modulePath && job.command === "make all"),
    );
    assert.deepEqual(
      jobs
        .filter((job) => job.modulePath === "packages/api")
        .map((job) => job.command),
      ["npm run test"],
    );
    assert.deepEqual(
      jobs
        .filter((job) => job.modulePath === "packages/large")
        .map((job) => job.command),
      ["make all", "make test"],
    );
  },
);

test(
  "同じ作業先に対象の定義があっても Git の無視対象からタスクを追加しない",
  buildTest,
  async (context) => {
    const { cwd, id, service } = await setup(context);
    writeFileSync(join(cwd, ".gitignore"), "packages/api/package.json\n");
    const directory = join(cwd, "packages/api");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "Makefile"), "all:\n\t@true\n");
    writeFileSync(
      join(directory, "package.json"),
      JSON.stringify({ scripts: { test: "echo ignored" } }),
    );

    const jobs = await service.api.jobs(id);
    assert.deepEqual(
      jobs
        .filter((job) => job.modulePath === "packages/api")
        .map((job) => job.command),
      ["make all", "make test"],
    );
  },
);

test(
  "UTF-8 に変換できない作業先があっても他の作業先のタスクを選べる",
  { ...buildTest, skip: process.platform !== "linux" },
  async (context) => {
    const { cwd, id, service } = await setup(context);
    const invalid = Buffer.concat([
      Buffer.from(cwd + "/"),
      Buffer.from([0xff]),
    ]);
    mkdirSync(invalid);
    writeFileSync(
      Buffer.concat([invalid, Buffer.from("/Makefile")]),
      "all:\n\t@true\n",
    );
    const valid = join(cwd, "packages/api");
    mkdirSync(valid, { recursive: true });
    writeFileSync(join(valid, "Makefile"), "all:\n\t@true\n");

    const jobs = await service.api.jobs(id);
    assert.deepEqual(
      [
        ...new Set(
          jobs.flatMap((job) => (job.modulePath ? [job.modulePath] : [])),
        ),
      ],
      ["packages/api"],
    );
  },
);

test(
  "ルートにだけ導入した TypeScript で子の tsconfig.json を検査する",
  buildTest,
  async (context) => {
    const { cwd, id, service, waitForIdle } = await setup(context);
    writeFileSync(join(cwd, ".gitignore"), "node_modules/\n");
    const modules = join(cwd, "node_modules");
    const binaries = join(modules, ".bin");
    mkdirSync(binaries, { recursive: true });
    const installedTypeScript = realpathSync(
      new URL("../node_modules/typescript", import.meta.url),
    );
    cpSync(installedTypeScript, join(modules, "typescript"), {
      recursive: true,
    });
    const platformPackage = `typescript-${process.platform}-${process.arch}`;
    const nativeTypeScript = realpathSync(
      join(dirname(installedTypeScript), "@typescript", platformPackage),
    );
    cpSync(nativeTypeScript, join(modules, "@typescript", platformPackage), {
      recursive: true,
    });
    symlinkSync("../typescript/bin/tsc", join(binaries, "tsc"));
    const modulePath = "packages/api";
    const directory = join(cwd, modulePath);
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(cwd, "tsconfig.json"),
      JSON.stringify({ files: ["root.ts"] }),
    );
    writeFileSync(join(cwd, "root.ts"), 'const broken: number = "root";');
    writeFileSync(
      join(directory, "tsconfig.json"),
      JSON.stringify({ files: ["module.ts"] }),
    );
    writeFileSync(join(directory, "package.json"), "{}");
    writeFileSync(join(directory, "module.ts"), "const correct: number = 1;");

    const job = (await service.api.jobs(id)).find(
      (job) => job.modulePath === modulePath && job.group === "TypeScript",
    );
    assert.ok(job?.moduleVersion);
    service.api.runModuleTask(id, job.key, job.moduleVersion);
    await waitForIdle();
    assert.equal(
      service.store.get(id).state,
      "completed",
      service.api
        .detail(id)
        .events.slice(-8)
        .map(({ text }) => text)
        .join("\n"),
    );
    assert.equal(existsSync(join(directory, "module.js")), false);
  },
);

test(
  "読めなくなったモジュールを除き、履歴から同名の別のタスクを選ばない",
  {
    ...buildTest,
    skip: process.platform === "win32" || process.getuid?.() === 0,
  },
  async (context) => {
    const { cwd, id, service, waitForIdle, results } = await setup(context);
    const apiDirectory = join(cwd, "packages/api");
    const webDirectory = join(cwd, "packages/web");
    for (const directory of [apiDirectory, webDirectory]) {
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, "Makefile"), "all:\n\t@true\n");
    }
    execFileSync("git", ["add", "packages"], { cwd });
    const selected = (await service.api.jobs(id)).find(
      (job) => job.modulePath === "packages/api" && job.command === "make all",
    );
    assert.ok(selected?.moduleVersion);
    service.api.runModuleTask(id, selected.key, selected.moduleVersion);
    await waitForIdle();
    const original = results().at(-1);
    assert.ok(original?.jobResult);
    const preview = await service.api.previewTaskRerun(id, original.seq);
    assert.ok(preview?.job.moduleVersion);

    chmodSync(apiDirectory, 0);
    try {
      const available = await service.api.jobs(id);
      assert.equal(
        available.some((job) => job.modulePath === "packages/api"),
        false,
      );
      assert.equal(
        available.some((job) => job.modulePath === "packages/web"),
        true,
      );
      assert.equal(
        await service.api.previewTaskRerun(id, original.seq),
        undefined,
      );
      service.api.rerunTask(
        id,
        original.seq,
        preview.job.key,
        preview.tree,
        preview.job.moduleVersion,
      );
      await waitForIdle();
      assert.ok(
        service.api
          .detail(id)
          .events.some(({ kind }) => kind === "taskRerunDefinitionChanged"),
      );
    } finally {
      chmodSync(apiDirectory, 0o755);
    }
  },
);

test(
  "選択したタスクの定義と無関係な変更は開始版の変更として案内する",
  buildTest,
  async (context) => {
    let modifyUnrelatedFile: (() => void) | undefined;
    const { cwd, id, service, waitForIdle } = await setup(context, () =>
      modifyUnrelatedFile?.(),
    );
    const directory = join(cwd, "packages/api");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "Makefile"), "all:\n\t@touch started\n");
    const job = (await service.api.jobs(id)).find(
      (job) => job.modulePath === "packages/api" && job.command === "make all",
    );
    assert.ok(job?.moduleVersion);
    const checkpoints = service.api
      .detail(id)
      .points.filter(({ label }) => label === "Before").length;
    modifyUnrelatedFile = () => {
      if (
        service.api.detail(id).points.filter(({ label }) => label === "Before")
          .length === checkpoints
      )
        return;
      modifyUnrelatedFile = undefined;
      writeFileSync(join(cwd, "input.txt"), "別の変更\n");
    };
    service.api.runModuleTask(id, job.key, job.moduleVersion);
    await waitForIdle();
    assert.equal(service.store.get(id).state, "failed");
    assert.equal(existsSync(join(directory, "started")), false);
    assert.ok(
      service.api
        .detail(id)
        .events.some(
          ({ kind, text }) =>
            kind === "taskModuleTreeChanged" && text.includes("開始版"),
        ),
    );
  },
);
