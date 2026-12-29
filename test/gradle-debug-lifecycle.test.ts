import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { expect, test, vi, type TestContext } from "vitest";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import {
  debugJavaSource,
  debugLine,
  debugReport,
  debugSource,
  gradle,
  gradleDebugAvailable,
  writeGradleDebugFixture,
} from "./fixtures/gradleDebug.ts";
import { javaRunJdkAvailable } from "./fixtures/javaRun.ts";

const report = `<testsuite name="example.AmountTest">
  <testcase name="rejectsNegativeAmount" classname="example.AmountTest">
    <failure>java.lang.AssertionError
      at example.AmountTest.rejectsNegativeAmount(AmountTest.java:${debugLine})
    </failure>
  </testcase>
</testsuite>`;

const query = {
  report: debugReport,
  reportVersion: fileTextVersion(report),
  className: "example.AmountTest",
  method: "rejectsNegativeAmount",
  line: debugLine,
};

async function fixture(
  { onTestFinished }: TestContext,
  writeProject: (repo: string) => Promise<void>,
) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-gradle-debug-it-"));
  vi.stubEnv("ADE_WORKTREES", join(scratch, "worktrees"));
  vi.stubEnv("GRADLE_USER_HOME", join(scratch, "gradle"));
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  onTestFinished(async () => {
    try {
      await service.shutdown();
      service.store.db.close();
    } finally {
      vi.unstubAllEnvs();
      await rm(scratch, { force: true, recursive: true });
    }
  });
  const repo = join(scratch, "project");
  await writeProject(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  async function createSession(title: string) {
    const session = await service.create(repo, title);
    const reportFile = join(session.cwd, debugReport);
    await mkdir(dirname(reportFile), { recursive: true });
    await writeFile(reportFile, report);
    return session;
  }
  const { id, cwd } = await createSession("Gradle");
  async function prepare() {
    const preview = await service.api.prepareGradleTestDebug(id, query);
    assert("approval" in preview, JSON.stringify(preview));
    return preview;
  }
  async function execute(approval: string) {
    assert.equal(service.api.startJavaRun(id, approval), true);
    const deadline = performance.now() + 30_000;
    do {
      const state = service.api.javaRunState(id);
      if (state?.phase === "finished") return state;
      assert(
        state?.phase !== "paused",
        "拒否する条件でテスト JVM が停止しました",
      );
      await setTimeout(50);
    } while (performance.now() < deadline);
    assert.fail(JSON.stringify(service.api.javaRunState(id)));
  }
  return {
    api: service.api,
    id,
    cwd,
    createSession,
    gradleHome: join(scratch, "gradle"),
    prepare,
    execute,
  };
}

async function gradleFixture(context: TestContext) {
  assert(gradle);
  vi.stubEnv("PATH", dirname(gradle) + ":" + process.env.PATH);
  return fixture(context, writeGradleDebugFixture);
}

const launcherMarker = "gradle-started";

async function writeGradleLauncherFixture(repo: string) {
  await mkdir(dirname(join(repo, debugSource)), { recursive: true });
  await writeFile(join(repo, debugSource), debugJavaSource);
  await writeFile(join(repo, "settings.gradle"), "include 'app'\n");
  await writeFile(
    join(repo, "app/build.gradle"),
    "apply from: 'test-setup.gradle'\n",
  );
  await writeFile(join(repo, "app/test-setup.gradle"), "");
  await writeFile(
    join(repo, "gradlew"),
    `#!/bin/sh\nprintf '%s\\n' "$PWD" >> "$GRADLE_USER_HOME/${launcherMarker}"\nexit 1\n`,
    { mode: 0o755 },
  );
}

async function launcherFixture(context: TestContext) {
  const project = await fixture(context, writeGradleLauncherFixture);
  await mkdir(project.gradleHome);
  return { ...project, marker: join(project.gradleHome, launcherMarker) };
}

const launcherOptions = {
  skip: process.platform !== "linux" || !javaRunJdkAvailable(),
  timeout: 35_000,
};

test(
  "Gradle の作業先と失敗テストを確認し、承認した実行 ID で起動する",
  launcherOptions,
  async (context) => {
    const { api, id, cwd, marker, prepare, execute } =
      await launcherFixture(context);
    const preview = await prepare();
    expect(preview).toMatchObject({
      cwd,
      mode: "debug",
      path: debugSource,
      breakpoints: [debugLine],
      gradle: {
        directory: join(cwd, "app"),
        executable: join(cwd, "gradlew"),
        task: "test",
        className: "example.AmountTest",
        method: "rejectsNegativeAmount",
        report: debugReport,
      },
    });
    assert(preview.gradle?.execution);
    assert.equal(api.javaRunState(id), undefined);
    await assert.rejects(readFile(marker), { code: "ENOENT" });

    const state = await execute(preview.approval);
    assert.equal(state.id, preview.gradle.execution);
    assert.match(state.stderr, /Gradle exited before the test JVM connected/);
    assert.equal(state.error, "gradle");
    assert.equal(await readFile(marker, "utf8"), cwd + "\n");
    assert.equal(api.startJavaRun(id, preview.approval), false);
  },
);

test(
  "Gradle の起動を取り消すと同じ承認 ID では起動できない",
  launcherOptions,
  async (context) => {
    const { api, id, marker, prepare } = await launcherFixture(context);
    const { approval } = await prepare();

    api.cancelJavaRunReview(id, approval);

    assert.equal(api.startJavaRun(id, approval), false);
    assert.equal(api.javaRunState(id), undefined);
    await assert.rejects(readFile(marker), { code: "ENOENT" });
  },
);

test(
  "Gradle の承認 ID を別セッションの作業ツリーに使えない",
  launcherOptions,
  async (context) => {
    const { api, id, marker, createSession, prepare } =
      await launcherFixture(context);
    const { approval } = await prepare();
    const other = await createSession("別セッション");
    const otherPreview = await api.prepareGradleTestDebug(other.id, query);
    assert("approval" in otherPreview, JSON.stringify(otherPreview));

    assert.equal(api.startJavaRun(other.id, approval), false);
    assert.equal(api.javaRunState(other.id), undefined);
    assert.equal(api.javaRunState(id), undefined);
    await assert.rejects(readFile(marker), { code: "ENOENT" });
  },
);

test(
  "失敗の記録がない Gradle レポートは承認できず、古い承認も使えない",
  launcherOptions,
  async (context) => {
    const { api, id, cwd, marker, prepare } = await launcherFixture(context);
    const { approval } = await prepare();
    const passingReport = `<testsuite><testcase classname="example.AmountTest" name="rejectsNegativeAmount"/></testsuite>`;
    await writeFile(join(cwd, debugReport), passingReport);

    assert.deepEqual(
      await api.prepareGradleTestDebug(id, {
        ...query,
        reportVersion: fileTextVersion(passingReport),
      }),
      { kind: "changed" },
    );
    assert.equal(api.startJavaRun(id, approval), false);
    assert.equal(api.javaRunState(id), undefined);
    await assert.rejects(readFile(marker), { code: "ENOENT" });
  },
);

test(
  "承認後に apply from の参照先を書き換えると gradlew が起動しない",
  launcherOptions,
  async (context) => {
    const { api, id, cwd, marker, prepare } = await launcherFixture(context);
    const { approval } = await prepare();
    await writeFile(join(cwd, "app/test-setup.gradle"), "version = 2\n");

    assert.equal(api.startJavaRun(id, approval), true);
    await vi.waitUntil(
      () => api.javaRunState(id)?.phase === "finished" || existsSync(marker),
      { timeout: 15_000 },
    );
    await assert.rejects(readFile(marker), { code: "ENOENT" });
    assert.equal(api.javaRunState(id)?.error, "changed");
  },
);

const realGradleOptions = { skip: !gradleDebugAvailable, timeout: 35_000 };

test(
  "Gradle の apply from を承認後に変更するとテストを起動しない",
  realGradleOptions,
  async (context) => {
    const { cwd, prepare, execute } = await gradleFixture(context);
    await writeFile(
      join(cwd, "app/build.gradle"),
      "apply from: 'test-setup.gradle'\n",
    );
    await writeFile(join(cwd, "app/test-setup.gradle"), "");
    const preview = await prepare();
    await writeFile(
      join(cwd, "app/test-setup.gradle"),
      "file('unexpected-build').text = 'ran'\n",
    );
    const state = await execute(preview.approval);
    assert.equal(state.error, "changed");
    await assert.rejects(readFile(join(cwd, "app/unexpected-build")), {
      code: "ENOENT",
    });
  },
);

test(
  "別ソースをコンパイルする Gradle タスクを拒否する",
  realGradleOptions,
  async (context) => {
    const { cwd, prepare, execute } = await gradleFixture(context);
    const alternate = join(
      cwd,
      "app/src/alternate/java/example/AmountTest.java",
    );
    await mkdir(dirname(alternate), { recursive: true });
    await writeFile(alternate, await readFile(join(cwd, debugSource)));
    await writeFile(
      join(cwd, "app/build.gradle"),
      "sourceSets.test.java.setSrcDirs(['src/alternate/java'])\n",
    );
    const state = await execute((await prepare()).approval);
    assert.equal(state.error, "gradle");
    assert.match(
      state.stderr,
      /must be compiled from the project's src\/test\/java directory/,
    );
    await assert.rejects(readFile(join(cwd, "app/grove-debug-worker.pid")), {
      code: "ENOENT",
    });
  },
);

test(
  "別ビルドのタスクを参照する Gradle 複合ビルドを拒否する",
  realGradleOptions,
  async (context) => {
    const { cwd, prepare, execute } = await gradleFixture(context);
    const settings = join(cwd, "settings.gradle");
    await writeFile(
      settings,
      (await readFile(settings, "utf8")) + "includeBuild('checks')\n",
    );
    await mkdir(join(cwd, "checks"), { recursive: true });
    await writeFile(
      join(cwd, "checks/settings.gradle"),
      "rootProject.name='checks'\n",
    );
    await writeFile(
      join(cwd, "checks/build.gradle"),
      "tasks.register('mark') { doLast { file('unexpected-build').text = 'ran' } }\n",
    );
    await writeFile(
      join(cwd, "app/build.gradle"),
      "test { dependsOn gradle.includedBuild('checks').task(':mark') }\n",
    );
    const state = await execute((await prepare()).approval);
    assert.equal(state.error, "gradle");
    assert.match(state.stderr, /requires a non-composite build/);
    await assert.rejects(readFile(join(cwd, "checks/unexpected-build")), {
      code: "ENOENT",
    });
  },
);

test(
  "独自 JUnit 4 ランナーをテスト JVM の起動前に拒否する",
  realGradleOptions,
  async (context) => {
    const { cwd, prepare, execute } = await gradleFixture(context);
    const file = join(cwd, debugSource);
    await writeFile(
      file,
      (await readFile(file, "utf8")).replace(
        "public class",
        "@org.junit.runner.RunWith(org.junit.runners.BlockJUnit4ClassRunner.class) public class",
      ),
    );
    const state = await execute((await prepare()).approval);
    assert.equal(state.error, "gradle");
    assert.match(state.stderr, /does not support custom JUnit runners/);
    await assert.rejects(readFile(join(cwd, "app/grove-debug-worker.pid")), {
      code: "ENOENT",
    });
  },
);

test(
  "Gradle のテスト JVM が接続の確認情報を失うと再開しない",
  realGradleOptions,
  async (context) => {
    const { cwd, prepare, execute } = await gradleFixture(context);
    await writeFile(
      join(cwd, "app/build.gradle"),
      "test { doFirst { systemProperties = systemProperties.findAll { key, value -> key != 'grove.debug.worker' } } }\n",
    );
    const state = await execute((await prepare()).approval);
    assert.equal(state.error, "gradle");
    assert.match(state.stderr, /test worker ownership mismatch/);
    await assert.rejects(readFile(join(cwd, "app/grove-debug-worker.pid")), {
      code: "ENOENT",
    });
  },
);

test(
  "Gradle が設定を読む間に apply from を変更するとテスト JVM を再開しない",
  realGradleOptions,
  async (context) => {
    const { cwd, gradleHome, prepare, execute } = await gradleFixture(context);
    const waiting = join(gradleHome, "waiting");
    const gate = join(gradleHome, "continue");
    await writeFile(
      join(cwd, "app/build.gradle"),
      `
new File(gradle.gradleUserHomeDir, 'waiting').text = 'ready'
def deadline = System.nanoTime() + 10_000_000_000L
while (!new File(gradle.gradleUserHomeDir, 'continue').exists()) {
    if (System.nanoTime() > deadline) throw new GradleException('Test gate did not open.')
    sleep(25)
}
apply from: 'test-setup.gradle'
`,
    );
    await writeFile(join(cwd, "app/test-setup.gradle"), "");
    const execution = execute((await prepare()).approval);
    const deadline = performance.now() + 12_000;
    try {
      while (true) {
        try {
          await readFile(waiting);
          break;
        } catch (error) {
          if (
            (error as NodeJS.ErrnoException).code !== "ENOENT" ||
            performance.now() > deadline
          )
            throw error;
          await setTimeout(25);
        }
      }
      await writeFile(
        join(cwd, "app/test-setup.gradle"),
        "new File(gradle.gradleUserHomeDir, 'modified-config-read').text = 'read'\n",
      );
    } finally {
      await writeFile(gate, "go");
    }
    const state = await execution;
    assert.equal(state.error, "changed");
    assert.equal(
      await readFile(join(gradleHome, "modified-config-read"), "utf8"),
      "read",
    );
    await assert.rejects(readFile(join(cwd, "app/grove-debug-worker.pid")), {
      code: "ENOENT",
    });
  },
);
