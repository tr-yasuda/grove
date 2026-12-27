import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { expect, test, vi, type TestContext } from "vitest";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const shellTest = { skip: process.platform === "win32" };

async function setup({ onTestFinished }: TestContext) {
  const scratch = mkdtempSync(join(tmpdir(), "grove-gradle-dependencies-"));
  const repo = join(scratch, "repo");
  const db = join(scratch, "profile.sqlite");
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  mkdirSync(join(repo, "actual module"), { recursive: true });
  writeFileSync(
    join(repo, "settings.gradle"),
    "rootProject.name = 'fixture'\n",
  );
  writeFileSync(join(repo, "actual module", "build.gradle"), "");
  writeFileSync(
    join(repo, "gradlew"),
    "#!/bin/sh\nprintf '%s\\n' \"$@\" >> runs.txt\nprintf '%s\\n' '+--- demo:common:1 -> 2'\n",
    { mode: 0o755 },
  );
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  const service = new Service(db, () => {});
  onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    rmSync(scratch, { recursive: true, force: true });
  });
  const { id, cwd } = await service.api.create(repo, "Gradle");
  const handlers = {
    ...service.api,
    flushDraftStorage: () => {},
    reloadRenderer: async () => {},
    setDialogLanguage: () => {},
    pluginCatalog: async () => "[]",
    choose: async () => repo,
    terminal: async () => {},
    input: () => {},
    terminalDrained: () => {},
  };
  return {
    id,
    cwd,
    api: service.api,
    repo,
    scratch,
    resetGradleConfirmation: () => service.resetGradleConfirmation(),
    invoke: (operation: string, ...args: unknown[]) =>
      dispatchDesktopRequest(handlers, operation, args),
    waitForIdle: () =>
      vi.waitFor(() => assert(!service.tasks.has(id)), { timeout: 10000 }),
    runs: join(cwd, "actual module", "runs.txt"),
    results: () =>
      service.api.detail(id).events.filter((event) => event.jobResult),
  };
}

test(
  "子モジュールの Gradle 依存ツリーを確認してから実行して採用版を履歴で読める",
  shellTest,
  async (context) => {
    const { id, cwd, invoke, waitForIdle, runs, results } =
      await setup(context);
    const query = {
      modulePath: "actual module",
      configuration: "runtimeClasspath",
    };
    const { confirmation, job } = await invoke(
      "previewGradleDependencies",
      id,
      query,
    );
    assert.equal(job.modulePath, "actual module");
    assert.match(
      job.command,
      /\.\.\/gradlew .* dependencies --configuration=runtimeClasspath$/u,
    );
    assert(!existsSync(runs));
    invoke("runGradleDependencies", id, confirmation);
    await waitForIdle();
    assert.match(
      readFileSync(runs, "utf8"),
      /dependencies\n--configuration=runtimeClasspath\n$/u,
    );
    assert(!existsSync(join(cwd, "runs.txt")));
    expect(results()[0]?.jobResult).toMatchObject({
      state: "completed",
      modulePath: "actual module",
      gradleDependencies: { query, stdout: "+--- demo:common:1 -> 2\n" },
    });
  },
);

test(
  "履歴の再実行で条件を保ち、確認後に作業ツリーが変われば停止して確認を破棄する",
  shellTest,
  async (context) => {
    const { id, cwd, api, invoke, waitForIdle, runs, results } =
      await setup(context);
    const query = {
      modulePath: "actual module",
      configuration: "test runtimeClasspath",
      dependency: "demo:common",
    };
    const { confirmation, job } = await invoke(
      "previewGradleDependencies",
      id,
      query,
    );
    invoke("runGradleDependencies", id, confirmation);
    await waitForIdle();
    const first = results()[0]!;
    const originalArgs = readFileSync(runs, "utf8");
    assert.match(
      originalArgs,
      /dependencyInsight\n--configuration=test runtimeClasspath\n--dependency=demo:common\n$/u,
    );
    assert.deepEqual(first.jobResult?.gradleDependencies?.query, query);

    const confirmed = await api.previewTaskRerun(id, first.seq);
    assert(confirmed?.confirmation);
    assert.equal(confirmed.job.command, job.command);
    const start = (preview: NonNullable<typeof confirmed>) =>
      invoke(
        "rerunTask",
        id,
        first.seq,
        preview.job.key,
        preview.tree,
        preview.job.moduleVersion,
        preview.confirmation,
      );
    const definition = join(cwd, "actual module", "build.gradle");
    writeFileSync(definition, "// changed after confirmation\n");
    start(confirmed);
    await waitForIdle();
    assert.equal(readFileSync(runs, "utf8"), originalArgs);
    assert(
      api
        .detail(id)
        .events.some(
          ({ kind }) =>
            kind === "taskRerunTreeChanged" ||
            kind === "taskRerunDefinitionChanged",
        ),
    );
    assert.equal(results().length, 1);
    writeFileSync(definition, "");
    assert.throws(() => start(confirmed), /確認/u);

    const refreshed = await api.previewTaskRerun(id, first.seq);
    assert(refreshed?.confirmation);
    start(refreshed);
    await waitForIdle();
    assert.equal(readFileSync(runs, "utf8"), originalArgs + originalArgs);
    assert.deepEqual(
      results().map(({ jobResult }) => jobResult?.gradleDependencies?.query),
      [query, query],
    );
  },
);

test(
  "依存関係の引数に紛らわしいオプションや作業ツリー外のパスを受け付けない",
  shellTest,
  async (context) => {
    const { id, cwd, invoke, runs } = await setup(context);
    for (const query of [
      { modulePath: "../outside", configuration: "runtimeClasspath" },
      { configuration: "--scan" },
      { configuration: "runtimeClasspath\ncheck" },
      { dependency: "demo:common" },
      { command: "test" },
    ]) {
      assert.throws(
        () => invoke("previewGradleDependencies", id, query),
        /引数が不正/u,
      );
    }
    assert(!existsSync(runs));
    assert(!existsSync(join(cwd, "runs.txt")));
  },
);

test(
  "Gradle の確認は他のセッションに渡せず、実行時に条件を上書きできない",
  shellTest,
  async (context) => {
    const { id, repo, invoke, waitForIdle, runs } = await setup(context);
    const query = {
      modulePath: "actual module",
      configuration: "runtimeClasspath",
    };
    const { confirmation } = await invoke(
      "previewGradleDependencies",
      id,
      query,
    );
    const other = await invoke("create", repo, "Other");
    assert.throws(
      () => invoke("runGradleDependencies", other.id, confirmation),
      /確認/u,
    );
    assert.throws(
      () =>
        invoke("runGradleDependencies", id, confirmation, {
          configuration: "testRuntimeClasspath",
        }),
      /引数が不正/u,
    );
    assert(!existsSync(runs));
    invoke("runGradleDependencies", id, confirmation);
    await waitForIdle();
    assert.match(
      readFileSync(runs, "utf8"),
      /--configuration=runtimeClasspath\n$/u,
    );
  },
);

test(
  "取消や画面再読込で確認を破棄し、進行中の確認も復活しない",
  shellTest,
  async (context) => {
    const { id, invoke, resetGradleConfirmation, runs } = await setup(context);
    const query = { modulePath: "actual module" };
    const cancelled = await invoke("previewGradleDependencies", id, query);
    invoke("cancelGradleConfirmation", id, cancelled.confirmation);
    assert.throws(
      () => invoke("runGradleDependencies", id, cancelled.confirmation),
      /確認/u,
    );
    const reloaded = await invoke("previewGradleDependencies", id, query);
    resetGradleConfirmation();
    assert.throws(
      () => invoke("runGradleDependencies", id, reloaded.confirmation),
      /確認/u,
    );
    const pending = invoke("previewGradleDependencies", id, query);
    resetGradleConfirmation();
    assert.equal(await pending, undefined);
    assert(!existsSync(runs));
  },
);

test(
  "Gradle が終了エラーを返した場合は長い出力でも標準エラーの理由が残る",
  shellTest,
  async (context) => {
    const { id, cwd, invoke, waitForIdle, results } = await setup(context);
    writeFileSync(
      join(cwd, "gradlew"),
      "#!/bin/sh\nprintf 'Root project tree\\n%40000s\\nstdout end\\n' ''\nprintf 'stderr start\\n%10000s\\nGradle error detail\\n' '' >&2\nexit 1\n",
    );
    const { confirmation } = await invoke("previewGradleDependencies", id, {});
    invoke("runGradleDependencies", id, confirmation);
    await waitForIdle();
    const result = results()[0]?.jobResult;
    assert.equal(result?.state, "failed");
    const report = result?.gradleDependencies;
    assert(report);
    assert.match(report.stdout, /^Root project tree\n/u);
    assert.doesNotMatch(report.stdout, /stdout end/u);
    assert(report.stdoutTruncated);
    assert(!report.resolutionFailed);
    assert.match(report.stderr, /Gradle error detail\n$/u);
    assert.doesNotMatch(report.stderr, /stderr start/u);
    assert(report.stderrTruncated);
  },
);

test(
  "Gradle の終了が正常でも表示上限の先にある依存関係の解決失敗を残す",
  shellTest,
  async (context) => {
    const { id, cwd, invoke, waitForIdle, results } = await setup(context);
    writeFileSync(
      join(cwd, "gradlew"),
      "#!/bin/sh\nprintf 'Root project tree\\n%40000s\\n+--- demo:missing:1 FAILED' ''\n",
    );
    const { confirmation } = await invoke("previewGradleDependencies", id, {});
    invoke("runGradleDependencies", id, confirmation);
    await waitForIdle();
    const result = results()[0]?.jobResult;
    assert.equal(result?.state, "completed");
    const report = result?.gradleDependencies;
    assert(report);
    assert.match(report.stdout, /^Root project tree\n/u);
    assert.doesNotMatch(report.stdout, /demo:missing/u);
    assert(report.stdoutTruncated);
    assert(report.resolutionFailed);
  },
);

test(
  "使い終えた Gradle の確認は実行前の版へ戻しても使えない",
  shellTest,
  async (context) => {
    const { id, invoke, waitForIdle, runs } = await setup(context);
    const query = {
      modulePath: "actual module",
      configuration: "runtimeClasspath",
    };
    const { confirmation } = await invoke(
      "previewGradleDependencies",
      id,
      query,
    );
    const start = () => invoke("runGradleDependencies", id, confirmation);
    start();
    await waitForIdle();
    assert(existsSync(runs));
    rmSync(runs);
    assert.throws(start, /確認/u);
    assert(!existsSync(runs));
  },
);

test(
  "PATH 上の Gradle は実体を確認し、起動前に差し替わったら止める",
  shellTest,
  async (context) => {
    const { id, cwd, scratch, invoke, waitForIdle, api } = await setup(context);
    const bin = join(scratch, "bin");
    mkdirSync(bin);
    const gradle = join(bin, "gradle");
    writeFileSync(gradle, "#!/bin/sh\nprintf 'original\\n' > launch.txt\n", {
      mode: 0o755,
    });
    vi.stubEnv("PATH", bin + ":" + process.env.PATH);
    rmSync(join(cwd, "gradlew"));
    const { confirmation, job } = await invoke(
      "previewGradleDependencies",
      id,
      {},
    );
    assert(job.command.startsWith(gradle + " "));
    writeFileSync(gradle, "#!/bin/sh\nprintf 'changed\\n' > launch.txt\n");
    invoke("runGradleDependencies", id, confirmation);
    await waitForIdle();
    assert(!existsSync(join(cwd, "launch.txt")));
    assert(
      api.detail(id).events.some(({ kind }) => kind === "taskModuleChanged"),
    );
  },
);

test(
  "作業ツリー外の親に Gradle の設定があれば確認と起動を拒否する",
  shellTest,
  async (context) => {
    const { id, cwd, scratch, invoke, waitForIdle, api } = await setup(context);
    rmSync(join(cwd, "settings.gradle"));
    writeFileSync(join(cwd, "build.gradle"), "");
    const { confirmation } = await invoke("previewGradleDependencies", id, {});
    writeFileSync(
      join(scratch, "settings.gradle"),
      "rootProject.name = 'outside'\n",
    );
    assert.equal(await invoke("previewGradleDependencies", id, {}), undefined);
    assert.throws(
      () => invoke("runGradleDependencies", id, confirmation),
      /確認/u,
    );
    rmSync(join(scratch, "settings.gradle"));

    const refreshed = await invoke("previewGradleDependencies", id, {});
    writeFileSync(
      join(scratch, "settings.gradle.kts"),
      'rootProject.name = "outside"\n',
    );
    invoke("runGradleDependencies", id, refreshed.confirmation);
    await waitForIdle();
    assert(
      api.detail(id).events.some(({ kind }) => kind === "taskModuleChanged"),
    );
    assert(!existsSync(join(cwd, "runs.txt")));
  },
);

test(
  "中断後は別プロセスグループの書き込みが止まるまで Gradle のセッションを解放しない",
  {
    skip: process.platform !== "linux",
    timeout: 10000,
  },
  async (context) => {
    const { id, cwd, api, invoke, waitForIdle, results } = await setup(context);
    writeFileSync(
      join(cwd, "gradlew"),
      `#!/bin/sh
setsid sh -c '
  trap "" TERM
  count=0
  while [ "$count" -lt 45 ] && [ ! -e finish ]; do
    printf "tick\\n" >> ticks
    count=$((count + 1))
    sleep 0.1
  done
' </dev/null >/dev/null 2>&1 &
wait
`,
    );
    const { confirmation } = await invoke("previewGradleDependencies", id, {});
    invoke("runGradleDependencies", id, confirmation);
    const ticks = join(cwd, "ticks");
    try {
      await vi.waitFor(() => assert(existsSync(ticks)), { timeout: 3000 });
      api.interrupt(id);
      await assert.rejects(api.previewGradleDependencies(id, {}), /実行中/u);
      await waitForIdle();
      const stopped = readFileSync(ticks, "utf8");
      await setTimeout(400);
      assert.equal(readFileSync(ticks, "utf8"), stopped);
      assert.equal(results()[0]?.jobResult?.state, "interrupted");
    } finally {
      writeFileSync(join(cwd, "finish"), "");
    }
  },
);
