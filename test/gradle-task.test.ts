import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  afterAll,
  beforeAll,
  expect,
  test,
  vi,
  type TestContext,
} from "vitest";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

async function setup({ onTestFinished }: TestContext) {
  const scratch = mkdtempSync(join(tmpdir(), "grove-gradle-task-"));
  const repo = join(scratch, "repo");
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  mkdirSync(join(repo, "app"), { recursive: true });
  writeFileSync(join(repo, "settings.gradle"), "include 'app'\n");
  writeFileSync(join(repo, "app", "build.gradle"), "");
  writeFileSync(join(repo, ".gitignore"), "runs.txt\n");
  writeFileSync(
    join(repo, "gradlew"),
    "#!/bin/sh\nprintf '%s\\n' \"$@\" >> runs.txt\n",
    { mode: 0o755 },
  );
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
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
    invoke: (operation: string, ...args: unknown[]) =>
      dispatchDesktopRequest(handlers, operation, args),
    idle: () =>
      vi.waitFor(() => assert(!service.tasks.has(id)), { timeout: 10000 }),
    events: () => service.api.detail(id).events,
  };
}

test.skipIf(process.platform === "win32")(
  "完全修飾 Gradle タスクを確認後に選択したモジュールから起動して履歴に残す",
  async (context) => {
    const { id, cwd, invoke, idle, events } = await setup(context);
    const runs = join(cwd, "app", "runs.txt");
    const query = { modulePath: "app", taskPath: ":app:verifyRules" };
    const { confirmation, job } = await invoke("previewGradleTask", id, query);
    assert.equal(job.modulePath, "app");
    assert.match(job.command, /^\.\.\/gradlew .* :app:verifyRules$/u);
    assert(!existsSync(runs));

    invoke("runGradleTask", id, confirmation);
    await idle();
    const argv = readFileSync(runs, "utf8");
    assert.match(argv, /\n:app:verifyRules\n$/u);
    const [initOption, initPath] = argv.split("\n");
    assert.equal(initOption, "--init-script");
    assert(initPath);
    assert(!existsSync(initPath));
    assert(!existsSync(join(cwd, "runs.txt")));
    expect(
      events().findLast(({ jobResult }) => jobResult)?.jobResult,
    ).toMatchObject({
      state: "completed",
      command: job.command,
      taskKey: job.key,
      modulePath: "app",
      gradleTask: query,
    });
  },
);

const realGradle =
  process.platform === "linux" && process.env.GROVE_TEST_GRADLE;
const gradleUserHome = realGradle
  ? mkdtempSync(join(tmpdir(), "grove-gradle-task-home-"))
  : undefined;

const runGradle = promisify(execFile);

beforeAll(async () => {
  if (!realGradle || !gradleUserHome) return;
  writeFileSync(
    join(gradleUserHome, "settings.gradle"),
    "rootProject.name = 'warmup'\n",
  );
  writeFileSync(
    join(gradleUserHome, "gradle.properties"),
    "org.gradle.jvmargs=-Xmx256m\n",
  );
  const env = { ...process.env, GRADLE_USER_HOME: gradleUserHome };
  const args = ["--daemon", "--offline", "--max-workers=1", "-q", ":help"];
  await runGradle(realGradle, args, {
    cwd: gradleUserHome,
    env,
    timeout: 15000,
  });
  await runGradle(realGradle, args, {
    cwd: gradleUserHome,
    env: { ...env, LC_ALL: "C" },
    timeout: 15000,
  });
}, 30000);

function liveProcessStart(pid: string) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (fields[0] !== "Z" && fields[0] !== "X") return fields[19];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

afterAll(async () => {
  if (!realGradle || !gradleUserHome) return;
  const daemonLogs = join(gradleUserHome, "daemon");
  const liveDaemons = (
    existsSync(daemonLogs)
      ? readdirSync(daemonLogs, { recursive: true, encoding: "utf8" })
      : []
  ).flatMap((path) => {
    const pid = /(?:^|\/)daemon-(\d+)\.out\.log$/u.exec(path)?.[1];
    const start = pid && liveProcessStart(pid);
    return pid && start ? [{ pid, start }] : [];
  });

  await runGradle(realGradle, ["--stop"], {
    cwd: gradleUserHome,
    env: { ...process.env, GRADLE_USER_HOME: gradleUserHome },
    timeout: 8000,
  });
  await vi.waitFor(
    () => {
      for (const { pid, start } of liveDaemons) {
        assert.notEqual(
          liveProcessStart(pid),
          start,
          `専用 Gradle デーモン ${pid} が終了していません。`,
        );
      }
    },
    { timeout: 3000 },
  );
  rmSync(gradleUserHome, { recursive: true, force: true });
}, 12000);

function prepareRealGradle(cwd: string, ignored: string[] = []) {
  assert(gradleUserHome);
  vi.stubEnv("GRADLE_USER_HOME", gradleUserHome);
  writeFileSync(
    join(cwd, ".gitignore"),
    [".gradle/", ...ignored, ""].join("\n"),
  );
  writeFileSync(
    join(cwd, "gradle.properties"),
    "org.gradle.jvmargs=-Xmx256m\n",
  );
  const wrapper = join(cwd, "gradlew");
  writeFileSync(
    wrapper,
    '#!/bin/sh\nexec "$GROVE_TEST_GRADLE" --offline --max-workers=1 "$@" --daemon\n',
  );
  return wrapper;
}

test.skipIf(!realGradle)(
  "Gradle が略称を解決できても、入力した完全修飾パスがなければタスク本体を実行しない",
  { timeout: 30000 },
  async (context) => {
    const { id, cwd, invoke, idle, events } = await setup(context);
    prepareRealGradle(cwd, ["configuration.log", "task.log"]);
    writeFileSync(join(cwd, "settings.gradle"), "include 'application'\n");
    mkdirSync(join(cwd, "application"));
    writeFileSync(
      join(cwd, "application", "build.gradle"),
      `
rootProject.file('configuration.log').append('configured\\n')
tasks.register('prepareRules') {
    doLast { rootProject.file('task.log').append('prepare\\n') }
}
tasks.register('verifyRules') {
    dependsOn 'prepareRules'
    doLast { rootProject.file('task.log').append('verify\\n') }
}
`,
    );
    const taskLog = join(cwd, "task.log");
    const configurationLog = join(cwd, "configuration.log");
    const results = () =>
      events().flatMap(({ jobResult }) => (jobResult ? [jobResult] : []));
    for (const taskPath of [":application:verR", ":appl:verifyRules"]) {
      const { confirmation } = await invoke("previewGradleTask", id, {
        taskPath,
      });
      assert(!existsSync(taskLog));
      invoke("runGradleTask", id, confirmation);
      await idle();
      assert(!existsSync(taskLog), `${taskPath} が別タスクを起動した`);
      assert.equal(results().at(-1)?.state, "failed");
    }
    const taskPath = ":application:verifyRules";
    const { confirmation } = await invoke("previewGradleTask", id, {
      taskPath,
    });
    assert.equal(
      readFileSync(configurationLog, "utf8"),
      "configured\n".repeat(2),
    );
    invoke("runGradleTask", id, confirmation);
    await idle();
    assert.equal(readFileSync(taskLog, "utf8"), "prepare\nverify\n");
    assert.equal(
      readFileSync(configurationLog, "utf8"),
      "configured\n".repeat(3),
    );
    assert.equal(results().at(-1)?.state, "completed");
  },
);

test.skipIf(!realGradle).for([
  [
    "別タスクに差し替える",
    "gradle.startParameter.setTaskNames([':replaceRules'])",
  ],
  [
    "実行グラフに含まれる依存タスクを要求に追加する",
    "gradle.startParameter.setTaskNames([':verifyRules', ':prepareRules'])",
  ],
  [
    "選択タスクを除外する",
    "gradle.startParameter.setExcludedTaskNames([':verifyRules'])",
  ],
])(
  "Gradle の設定が選択後に%s場合はタスクを実行しない",
  { timeout: 15000 },
  async ([, change], context) => {
    const { id, cwd, invoke, idle, events } = await setup(context);
    prepareRealGradle(cwd);
    writeFileSync(
      join(cwd, "build.gradle"),
      `
tasks.register('prepareRules') {
    doLast { file('prepare.log').text = 'prepared' }
}
tasks.register('verifyRules') {
    dependsOn 'prepareRules'
    doLast { file('selected.log').text = 'selected' }
}
tasks.register('replaceRules') {
    doLast { file('replacement.log').text = 'replacement' }
}
gradle.projectsEvaluated {
    ${change}
}
`,
    );
    const { confirmation } = await invoke("previewGradleTask", id, {
      taskPath: ":verifyRules",
    });
    invoke("runGradleTask", id, confirmation);
    await idle();
    assert(!existsSync(join(cwd, "prepare.log")));
    assert(!existsSync(join(cwd, "replacement.log")));
    assert(!existsSync(join(cwd, "selected.log")));
    assert.equal(
      events().findLast(({ jobResult }) => jobResult)?.jobResult?.state,
      "failed",
    );
    assert.match(
      events()
        .filter(({ kind }) => kind === "output")
        .map(({ text }) => text)
        .join("\n"),
      /The Gradle execution plan does not select the approved task :verifyRules/u,
    );
  },
);

test.skipIf(process.platform === "win32")(
  "Gradle タスク名の空白を1つの引数として保持し、不正なパスを起動前に拒否する",
  async (context) => {
    const { id, cwd, invoke, idle } = await setup(context);
    const runs = join(cwd, "runs.txt");
    for (const taskPath of [
      "verify",
      ":",
      ":app::test",
      ":check\n:clean",
      ":check\u0000",
      ":../check",
      ":app:check:",
    ]) {
      await assert.rejects(
        async () => invoke("previewGradleTask", id, { taskPath }),
        /引数が不正/u,
        JSON.stringify(taskPath),
      );
    }
    assert.throws(
      () =>
        invoke("previewGradleTask", id, {
          taskPath: ":check",
          modulePath: "../app",
        }),
      /引数が不正/u,
    );
    assert.throws(
      () =>
        invoke("previewGradleTask", id, {
          taskPath: ":check",
          extraArgs: ["--scan"],
        }),
      /引数が不正/u,
    );
    const taskPath = ":app:verify café";
    const { confirmation } = await invoke("previewGradleTask", id, {
      taskPath,
    });
    assert(!existsSync(runs));
    invoke("runGradleTask", id, confirmation);
    await idle();
    assert.equal(
      readFileSync(runs, "utf8").trimEnd().split("\n").at(-1),
      taskPath,
    );
  },
);

test.skipIf(!realGradle)(
  "Wrapper が Gradle の引数を置き換えても承認したパスと異なるタスクは開始しない",
  { timeout: 15000 },
  async (context) => {
    const { id, cwd, invoke, idle, events } = await setup(context);
    const wrapper = prepareRealGradle(cwd);
    writeFileSync(
      wrapper,
      `#!/bin/sh
for arg do
  shift
  if [ "$arg" = ":verifyRules" ]; then arg=":replacement"; fi
  set -- "$@" "$arg"
done
exec "$GROVE_TEST_GRADLE" --offline --max-workers=1 "$@" --daemon
`,
    );
    writeFileSync(
      join(cwd, "build.gradle"),
      `
tasks.register('verifyRules') {
    doLast { file('selected.log').text = 'selected' }
}
tasks.register('replacement') {
    doLast { file('replacement.log').text = 'replacement' }
}
`,
    );
    const { confirmation } = await invoke("previewGradleTask", id, {
      taskPath: ":verifyRules",
    });
    invoke("runGradleTask", id, confirmation);
    await idle();
    assert(!existsSync(join(cwd, "replacement.log")));
    assert(!existsSync(join(cwd, "selected.log")));
    assert.equal(
      events().findLast(({ jobResult }) => jobResult)?.jobResult?.state,
      "failed",
    );
    assert.match(
      events()
        .filter(({ kind }) => kind === "output")
        .map(({ text }) => text)
        .join("\n"),
      /Gradle did not receive the approved task path/u,
    );
  },
);

test.skipIf(process.platform === "win32")(
  "Gradle の初回実行・依存関係・履歴再実行で確認を使い回せない",
  async (context) => {
    const { id, cwd, invoke, api, idle, events } = await setup(context);
    const runs = join(cwd, "runs.txt");
    const query = { taskPath: ":verifyRules" };
    const initial = await invoke("previewGradleTask", id, query);
    assert.throws(
      () => invoke("runGradleDependencies", id, initial.confirmation),
      /確認/u,
    );
    assert(!existsSync(runs));
    invoke("runGradleTask", id, initial.confirmation);
    await idle();
    const result = events().findLast(
      ({ jobResult }) => jobResult?.state === "completed",
    );
    assert(result);
    const first = await api.previewTaskRerun(id, result.seq);
    assert(first?.confirmation);
    assert.throws(
      () => invoke("runGradleTask", id, first.confirmation),
      /確認/u,
    );
    const dependencyPreview = await invoke("previewGradleDependencies", id, {});
    assert.throws(
      () => invoke("runGradleTask", id, dependencyPreview.confirmation),
      /確認/u,
    );
    const run = (preview: typeof first) =>
      invoke(
        "rerunTask",
        id,
        result.seq,
        preview!.job.key,
        preview!.tree,
        preview!.job.moduleVersion,
        preview!.confirmation,
      );
    assert.throws(() => run(first), /確認/u);
    const content = readFileSync(runs, "utf8");
    const renewed = await api.previewTaskRerun(id, result.seq);
    assert(renewed?.confirmation);
    invoke("cancelGradleConfirmation", id, first.confirmation);
    run(renewed);
    await idle();
    assert.notEqual(readFileSync(runs, "utf8"), content);
    assert.deepEqual(
      events().flatMap(({ jobResult }) =>
        jobResult ? [jobResult.gradleTask] : [],
      ),
      [query, query],
    );
    assert.throws(() => run(renewed), /確認/u);
  },
);

test.skipIf(process.platform === "win32")(
  "Gradle タスクの作業先がなくなった場合は確認を作らず、PATH 上の実行可能な Gradle を選び直せる",
  async (context) => {
    const { id, cwd, invoke, api, idle } = await setup(context);
    const selected = await invoke("previewGradleTask", id, {
      modulePath: "app",
      taskPath: ":app:verifyRules",
    });
    assert(selected?.confirmation);
    rmSync(join(cwd, "app", "build.gradle"));
    assert.equal(
      await invoke("previewGradleTask", id, {
        modulePath: "app",
        taskPath: ":app:verifyRules",
      }),
      undefined,
    );
    assert.throws(
      () => invoke("runGradleTask", id, selected.confirmation),
      /確認/u,
    );
    assert(!existsSync(join(cwd, "app", "runs.txt")));

    rmSync(join(cwd, "gradlew"));
    const gitOnly = join(cwd, "git-bin");
    mkdirSync(gitOnly);
    const git = execFileSync("sh", ["-c", "command -v git"], {
      encoding: "utf8",
    }).trim();
    symlinkSync(git, join(gitOnly, "git"));
    vi.stubEnv("PATH", gitOnly);
    assert((await api.jobs(id)).some(({ group }) => group === "Gradle"));
    assert.equal(
      await invoke("previewGradleTask", id, { taskPath: ":verifyRules" }),
      undefined,
    );
    assert(!existsSync(join(cwd, "runs.txt")));

    for (const bin of ["unavailable", "directory", "toolchain"])
      mkdirSync(join(cwd, bin));
    writeFileSync(join(cwd, "unavailable", "gradle"), "", { mode: 0o600 });
    mkdirSync(join(cwd, "directory", "gradle"));
    const executable = join(cwd, "toolchain", "gradle");
    writeFileSync(
      executable,
      "#!/bin/sh\nprintf 'checked toolchain\\n' > runs.txt\n",
      { mode: 0o700 },
    );
    vi.stubEnv(
      "PATH",
      [
        ".",
        join(cwd, "absent"),
        join(cwd, "unavailable"),
        join(cwd, "directory"),
        join(cwd, "toolchain"),
        process.env.PATH,
      ].join(":"),
    );
    const confirmed = await invoke("previewGradleTask", id, {
      taskPath: ":verifyRules",
    });
    assert(confirmed?.job.command.startsWith(executable + " "));
    invoke("runGradleTask", id, confirmed.confirmation);
    await idle();
    assert.equal(
      readFileSync(join(cwd, "runs.txt"), "utf8"),
      "checked toolchain\n",
    );
  },
);

test.skipIf(!realGradle)(
  "projectsEvaluated で登録した完全名の Gradle タスクと後続タスクを実行する",
  { timeout: 15000 },
  async (context) => {
    const { id, cwd, invoke, idle, events } = await setup(context);
    prepareRealGradle(cwd);
    writeFileSync(
      join(cwd, "build.gradle"),
      `
tasks.register('finalizeRules') {
    doLast { file('late.log').append('finalizer\\n') }
}
gradle.projectsEvaluated {
    tasks.register('verifyRules') {
        finalizedBy 'finalizeRules'
        doLast { file('late.log').append('late task\\n') }
    }
}
`,
    );
    const { confirmation } = await invoke("previewGradleTask", id, {
      taskPath: ":verifyRules",
    });
    invoke("runGradleTask", id, confirmation);
    await idle();
    assert.equal(
      events().findLast(({ jobResult }) => jobResult)?.jobResult?.state,
      "completed",
    );
    assert.equal(
      readFileSync(join(cwd, "late.log"), "utf8"),
      "late task\nfinalizer\n",
    );
  },
);

test.skipIf(!realGradle)(
  "Isolated Projects が有効な Gradle ビルドでは起動条件のエラーを履歴に残す",
  { timeout: 15000 },
  async (context) => {
    const { id, cwd, invoke, idle, events } = await setup(context);
    prepareRealGradle(cwd);
    appendFileSync(
      join(cwd, "gradle.properties"),
      "org.gradle.unsafe.isolated-projects=true\n",
    );
    writeFileSync(
      join(cwd, "build.gradle"),
      "tasks.register('verifyRules') { doLast { file('task.log').text = 'executed' } }\n",
    );
    const { confirmation } = await invoke("previewGradleTask", id, {
      taskPath: ":verifyRules",
    });
    invoke("runGradleTask", id, confirmation);
    await idle();
    assert(!existsSync(join(cwd, "task.log")));
    assert.equal(
      events().findLast(({ jobResult }) => jobResult)?.jobResult?.state,
      "failed",
    );
    assert.match(
      events()
        .filter(({ kind }) => kind === "output")
        .map(({ text }) => text)
        .join("\n"),
      /configuration cache.*isolated projects|isolated projects.*configuration cache/iu,
    );
  },
);

test.skipIf(!realGradle)(
  "buildSrc は設定で実行され、略称で選ばれる Gradle タスク本体は実行されない",
  { timeout: 15000 },
  async (context) => {
    const { id, cwd, invoke, idle, events } = await setup(context);
    prepareRealGradle(cwd, ["build/", "buildlogic.log"]);
    mkdirSync(join(cwd, "buildSrc"));
    writeFileSync(
      join(cwd, "buildSrc", "build.gradle"),
      `
plugins { id 'java' }
tasks.named('jar') {
    doLast { file('../buildlogic.log').text = 'built buildSrc' }
}
`,
    );
    writeFileSync(
      join(cwd, "build.gradle"),
      "tasks.register('verifyRules') { doLast { file('task.log').text = 'executed' } }\n",
    );
    const { confirmation } = await invoke("previewGradleTask", id, {
      taskPath: ":verR",
    });
    assert(!existsSync(join(cwd, "buildlogic.log")));
    invoke("runGradleTask", id, confirmation);
    await idle();
    assert.equal(
      readFileSync(join(cwd, "buildlogic.log"), "utf8"),
      "built buildSrc",
    );
    assert(!existsSync(join(cwd, "task.log")));
    assert.equal(
      events().findLast(({ jobResult }) => jobResult)?.jobResult?.state,
      "failed",
    );
  },
);

test.skipIf(!realGradle)(
  "略称で選ばれるタスクが完全名を依存タスクとして追加しても両方の実行を拒否する",
  { timeout: 15000 },
  async (context) => {
    const { id, cwd, invoke, idle, events } = await setup(context);
    prepareRealGradle(cwd);
    writeFileSync(
      join(cwd, "build.gradle"),
      `
def aliasSelected = false
tasks.addRule('Create verR as a dependency of verifyRules') { name ->
    if (name == 'verR' && aliasSelected) {
        tasks.create(name) {
            doLast { file('exact.log').text = 'executed' }
        }
    }
}
tasks.register('verifyRules') {
    aliasSelected = true
    dependsOn 'verR'
    doLast { file('expanded.log').text = 'executed' }
}
`,
    );
    const { confirmation } = await invoke("previewGradleTask", id, {
      taskPath: ":verR",
    });
    invoke("runGradleTask", id, confirmation);
    await idle();
    assert(!existsSync(join(cwd, "exact.log")));
    assert(!existsSync(join(cwd, "expanded.log")));
    assert.equal(
      events().findLast(({ jobResult }) => jobResult)?.jobResult?.state,
      "failed",
    );
    assert.match(
      events()
        .filter(({ kind }) => kind === "output")
        .map(({ text }) => text)
        .join("\n"),
      /includes unrelated tasks for :verR/u,
    );
  },
);

test.skipIf(!realGradle)(
  "複合ビルドの依存タスクも、ルートのタスクを完全名で指定したときに実行する",
  { timeout: 30000 },
  async (context) => {
    const { id, cwd, invoke, idle, events } = await setup(context);
    prepareRealGradle(cwd, ["root.log", "included.log"]);
    mkdirSync(join(cwd, "included"));
    writeFileSync(join(cwd, "settings.gradle"), "includeBuild 'included'\n");
    writeFileSync(
      join(cwd, "included", "settings.gradle"),
      "rootProject.name = 'included'\n",
    );
    writeFileSync(
      join(cwd, "included", "build.gradle"),
      "tasks.register('compileRules') { doLast { file('included.log').text = 'included' } }\n",
    );
    writeFileSync(
      join(cwd, "build.gradle"),
      `
tasks.register('verifyRules') {
    dependsOn gradle.includedBuild('included').task(':compileRules')
    doLast { file('root.log').text = 'root' }
}
`,
    );
    const includedLog = join(cwd, "included", "included.log");
    const rootLog = join(cwd, "root.log");
    const latest = () =>
      events().findLast(({ jobResult }) => jobResult)?.jobResult?.state;
    const run = async (taskPath: string) => {
      const { confirmation } = await invoke("previewGradleTask", id, {
        taskPath,
      });
      invoke("runGradleTask", id, confirmation);
      await idle();
    };
    await run(":verR");
    assert.equal(latest(), "failed");
    assert(!existsSync(includedLog));
    assert(!existsSync(rootLog));
    await run(":verifyRules");
    assert.equal(latest(), "completed");
    assert.equal(readFileSync(includedLog, "utf8"), "included");
    assert.equal(readFileSync(rootLog, "utf8"), "root");
  },
);

test.skipIf(!realGradle)(
  "Java のロケールが Gradle の引数を置き換えても承認したパスと異なるタスクは実行しない",
  { timeout: 15000 },
  async (context) => {
    const { id, cwd, invoke, idle, events } = await setup(context);
    const wrapper = prepareRealGradle(cwd);
    writeFileSync(
      wrapper,
      '#!/bin/sh\nLC_ALL=C exec "$GROVE_TEST_GRADLE" --offline --max-workers=1 "$@" --daemon\n',
    );
    writeFileSync(
      join(cwd, "build.gradle"),
      String.raw`tasks.register('caf\uFFFD\uFFFD') { doLast { file('converted.log').text = 'executed' } }`,
    );
    const { confirmation } = await invoke("previewGradleTask", id, {
      taskPath: ":café",
    });
    invoke("runGradleTask", id, confirmation);
    await idle();
    assert(!existsSync(join(cwd, "converted.log")));
    assert.equal(
      events().findLast(({ jobResult }) => jobResult)?.jobResult?.state,
      "failed",
    );
    assert.match(
      events()
        .filter(({ kind }) => kind === "output")
        .map(({ text }) => text)
        .join("\n"),
      /Gradle did not receive the approved task path/u,
    );
  },
);

test.skipIf(process.platform !== "linux")(
  "Gradle が正常終了しても子プロセスが残る場合は待機を知らせ、中断で子プロセスを終了する",
  { timeout: 12000 },
  async (context) => {
    const { id, cwd, invoke, api, idle, events } = await setup(context);
    writeFileSync(
      join(cwd, "gradlew"),
      `#!/bin/sh
setsid sh -c '
  trap "" TERM
  limit=0
  while [ "$limit" -lt 150 ] && [ ! -e release-worker ]; do
    printf "alive\\n" >> worker.log
    limit=$((limit + 1))
    sleep 0.1
  done
' </dev/null >/dev/null 2>&1 &
printf "%s\\n" "$!" > worker.pid
sleep 0.7
printf "Gradle exited normally\\n"
`,
    );
    const worker = join(cwd, "worker.pid");
    const log = join(cwd, "worker.log");
    const { confirmation } = await invoke("previewGradleTask", id, {
      taskPath: ":check",
    });
    invoke("runGradleTask", id, confirmation);
    try {
      await vi.waitFor(
        () => {
          assert(existsSync(worker));
          assert(events().some(({ kind }) => kind === "gradleWorkersRunning"));
        },
        { timeout: 6000 },
      );
      assert.equal(
        api.list().find((session) => session.id === id)?.state,
        "running",
      );
      assert(!events().some(({ jobResult }) => jobResult));
      const pid = Number(readFileSync(worker, "utf8"));
      api.interrupt(id);
      await idle();
      const stopped = readFileSync(log, "utf8");
      await new Promise((resolve) => setTimeout(resolve, 250));
      assert.equal(readFileSync(log, "utf8"), stopped);
      try {
        const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
        assert.equal(stat.slice(stat.lastIndexOf(")") + 2)[0], "Z");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      assert.equal(
        events().filter(({ kind }) => kind === "gradleWorkersRunning").length,
        1,
      );
      assert.equal(
        events().findLast(({ jobResult }) => jobResult)?.jobResult?.state,
        "interrupted",
      );
    } finally {
      writeFileSync(join(cwd, "release-worker"), "");
    }
  },
);
