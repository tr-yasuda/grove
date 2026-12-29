import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { test, vi, type TestContext } from "vitest";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import {
  debugLine,
  debugReport,
  debugSource,
  gradle,
  gradleDebugAvailable,
  writeGradleDebugFixture,
} from "./fixtures/gradleDebug.ts";

const report = `<testsuite name="example.AmountTest">
  <testcase name="rejectsNegativeAmount" classname="example.AmountTest">
    <failure>java.lang.AssertionError
      at example.AmountTest.rejectsNegativeAmount(AmountTest.java:${debugLine})
    </failure>
  </testcase>
</testsuite>`;

async function fixture({ onTestFinished }: TestContext) {
  assert(gradle);
  const scratch = await mkdtemp(join(tmpdir(), "grove-gradle-debug-it-"));
  vi.stubEnv("ADE_WORKTREES", join(scratch, "worktrees"));
  vi.stubEnv("GRADLE_USER_HOME", join(scratch, "gradle"));
  vi.stubEnv("PATH", dirname(gradle) + ":" + process.env.PATH);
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
  await writeGradleDebugFixture(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  const session = await service.create(repo, "Gradle");
  const reportFile = join(session.cwd, debugReport);
  await mkdir(dirname(reportFile), { recursive: true });
  await writeFile(reportFile, report);
  async function prepare() {
    const preview = await service.api.prepareGradleTestDebug(session.id, {
      report: debugReport,
      reportVersion: fileTextVersion(report),
      className: "example.AmountTest",
      method: "rejectsNegativeAmount",
      line: debugLine,
    });
    assert("approval" in preview, JSON.stringify(preview));
    return preview.approval;
  }
  async function execute(approval: string) {
    assert.equal(service.api.startJavaRun(session.id, approval), true);
    const deadline = performance.now() + 30_000;
    do {
      const state = service.api.javaRunState(session.id);
      if (state?.phase === "finished") return state;
      assert(
        state?.phase !== "paused",
        "拒否する条件でテスト JVM が停止しました",
      );
      await setTimeout(50);
    } while (performance.now() < deadline);
    assert.fail(JSON.stringify(service.api.javaRunState(session.id)));
  }
  return {
    cwd: session.cwd,
    gradleHome: join(scratch, "gradle"),
    prepare,
    execute,
  };
}

const options = { skip: !gradleDebugAvailable, timeout: 35_000 };

test(
  "Gradle の apply from を承認後に変更するとテストを起動しない",
  options,
  async (context) => {
    const { cwd, prepare, execute } = await fixture(context);
    await writeFile(
      join(cwd, "app/build.gradle"),
      "apply from: 'test-setup.gradle'\n",
    );
    await writeFile(join(cwd, "app/test-setup.gradle"), "");
    const approval = await prepare();
    await writeFile(
      join(cwd, "app/test-setup.gradle"),
      "file('unexpected-build').text = 'ran'\n",
    );
    const state = await execute(approval);
    assert.equal(state.error, "changed");
    await assert.rejects(readFile(join(cwd, "app/unexpected-build")), {
      code: "ENOENT",
    });
  },
);

test(
  "別ソースをコンパイルする Gradle タスクを拒否する",
  options,
  async (context) => {
    const { cwd, prepare, execute } = await fixture(context);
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
    const state = await execute(await prepare());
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
  options,
  async (context) => {
    const { cwd, prepare, execute } = await fixture(context);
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
    const state = await execute(await prepare());
    assert.equal(state.error, "gradle");
    assert.match(state.stderr, /requires a non-composite build/);
    await assert.rejects(readFile(join(cwd, "checks/unexpected-build")), {
      code: "ENOENT",
    });
  },
);

test(
  "独自 JUnit 4 ランナーをテスト JVM の起動前に拒否する",
  options,
  async (context) => {
    const { cwd, prepare, execute } = await fixture(context);
    const file = join(cwd, debugSource);
    await writeFile(
      file,
      (await readFile(file, "utf8")).replace(
        "public class",
        "@org.junit.runner.RunWith(org.junit.runners.BlockJUnit4ClassRunner.class) public class",
      ),
    );
    const state = await execute(await prepare());
    assert.equal(state.error, "gradle");
    assert.match(state.stderr, /does not support custom JUnit runners/);
    await assert.rejects(readFile(join(cwd, "app/grove-debug-worker.pid")), {
      code: "ENOENT",
    });
  },
);

test(
  "Gradle のテスト JVM が接続の確認情報を失うと再開しない",
  options,
  async (context) => {
    const { cwd, prepare, execute } = await fixture(context);
    await writeFile(
      join(cwd, "app/build.gradle"),
      "test { doFirst { systemProperties = systemProperties.findAll { key, value -> key != 'grove.debug.worker' } } }\n",
    );
    const state = await execute(await prepare());
    assert.equal(state.error, "gradle");
    assert.match(state.stderr, /test worker ownership mismatch/);
    await assert.rejects(readFile(join(cwd, "app/grove-debug-worker.pid")), {
      code: "ENOENT",
    });
  },
);

test(
  "Gradle が設定を読む間に apply from を変更するとテスト JVM を再開しない",
  options,
  async (context) => {
    const { cwd, gradleHome, prepare, execute } = await fixture(context);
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
    const execution = execute(await prepare());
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
