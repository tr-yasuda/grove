import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { test, vi, type TestContext } from "vitest";
import type {
  JavaMove,
  JavaRunOptions,
  JavaRunPreview,
  JavaRunState,
  JavaValueInspection,
} from "../src/modules/java/runContract.ts";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import { javaRuntime } from "../src/modules/java/runTarget.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { deferred } from "./deferred.ts";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import {
  javaDebugSource,
  javaRunJdkAvailable,
  javaRunPath as path,
} from "./fixtures/javaRun.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const source = `package example;
import java.nio.file.*;
import java.util.Arrays;
public class Example {
  public static void main(String[] args) throws Exception {
    if (System.getProperty("grove.option") != null || System.getenv("GROVE_JAVA_TEST_CREDENTIAL") != null) throw new Error("inherited injected option");
    Files.writeString(Path.of("observed.txt"), Arrays.toString(args));
    System.out.println("実行完了");
  }
}
`;
const skip = !javaRunJdkAvailable();

async function fixture(
  context: TestContext,
  content = source,
  sourcePath = path,
) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-java-it-"));
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const service = new Service(join(scratch, "grove.sqlite"), () => {});
  context.onTestFinished(async () => {
    try {
      await service.shutdown();
      service.store.db.close();
    } finally {
      vi.unstubAllEnvs();
      await rm(scratch, { recursive: true, force: true });
    }
  });
  const repo = join(scratch, "repo");
  await mkdir(join(repo, "src/example"), { recursive: true });
  await writeFile(join(repo, sourcePath), content);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  const session = await service.create(repo, "Java");
  const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
    ...service.api,
    choose: async () => undefined,
    terminal: async () => {},
    input: () => {},
    terminalDrained: () => {},
    flushDraftStorage: () => {},
    reloadRenderer: async () => {},
    setDialogLanguage: () => {},
    pluginCatalog: async () => "",
  };
  const request = (name: string, ...args: unknown[]) =>
    dispatchDesktopRequest(handlers, name, args);
  const state = () =>
    request("javaRunState", session.id) as JavaRunState | undefined;
  async function prepare(options: Partial<JavaRunOptions> = {}) {
    const approval = (await request("prepareJavaRun", session.id, sourcePath, {
      mode: "run",
      args: [],
      breakpoints: [],
      version: fileTextVersion(content),
      ...options,
    })) as JavaRunPreview | { kind: string };
    assert("approval" in approval, JSON.stringify(approval));
    return approval;
  }
  async function phase(target: JavaRunState["phase"]) {
    return waitFor(() => {
      const observed = state();
      if (observed?.phase === target) return observed;
      if (observed?.phase === "finished") assert.fail(JSON.stringify(observed));
      return undefined;
    });
  }
  function move(run: JavaRunState, action: JavaMove) {
    assert(run.pause);
    return request("moveJavaRun", session.id, run.id, run.pause.id, action);
  }
  function inspectLocal(
    run: JavaRunState,
    name: string,
    offset = 0,
    view?: "fields",
  ) {
    assert(run.pause);
    const reference = run.pause.frames[0].variables.find(
      (value) => value.name === name,
    )?.reference;
    assert(reference !== undefined, name);
    return request(
      "inspectJavaRunValue",
      session.id,
      run.id,
      run.pause.id,
      reference,
      offset,
      ...(view ? [view] : []),
    ) as Promise<JavaValueInspection>;
  }
  return {
    service,
    session,
    request,
    prepare,
    phase,
    move,
    state,
    scratch,
    inspectLocal,
  };
}

async function useTestJavaLauncher(scratch: string, script: string) {
  const standInJdk = join(scratch, "controlled-jdk");
  const bin = join(standInJdk, "bin");
  await mkdir(bin, { recursive: true });
  await mkdir(join(standInJdk, "lib"));
  await writeFile(
    join(standInJdk, "release"),
    'JAVA_VERSION="21.0.0"\nMODULES="jdk.compiler jdk.jdi"\n',
  );
  await writeFile(join(standInJdk, "lib", "modules"), "test JDK manifest");
  const launcher = join(bin, "java");
  await writeFile(launcher, `#!${process.execPath}\n${script}`, {
    mode: 0o700,
  });
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  return realpath(launcher);
}

async function waitFor<T>(read: () => T | undefined) {
  for (let count = 0; count < 600; count++) {
    const result = read();
    if (result !== undefined) return result;
    await setTimeout(50);
  }
  assert.fail("期待した Java の実行状態を取得できませんでした");
}

test(
  "確認した保存版を作業ツリー内で開始し引数と終了結果を受け取る",
  { skip, timeout: 35000 },
  async (context) => {
    const japanesePath = "src/example/計算.java";
    const { request, session, prepare, phase } = await fixture(
      context,
      source.replace("class Example", "class 計算"),
      japanesePath,
    );
    const args = ["two words", "", "@unchanged", "-Xmx1m", "日本語"];
    vi.stubEnv("LC_ALL", "C");
    vi.stubEnv("JAVA_TOOL_OPTIONS", "-Dgrove.option=unexpected");
    vi.stubEnv("JDK_JAVA_OPTIONS", "-Dgrove.option=unexpected");
    vi.stubEnv("_JAVA_OPTIONS", "-Dgrove.option=unexpected");
    vi.stubEnv("JDK_JAVAC_OPTIONS", "-processor missing.UntrustedProcessor");
    vi.stubEnv("GROVE_JAVA_TEST_CREDENTIAL", "test-only-value");
    const approval = await prepare({ args });
    assert.equal(approval.path, japanesePath);
    assert.equal(approval.cwd, session.cwd);
    assert.match(approval.executable, /\/java$/);
    assert.deepEqual(approval.args, args);
    const observed = join(session.cwd, "observed.txt");
    await assert.rejects(readFile(observed), { code: "ENOENT" });
    assert.equal(
      await request("startJavaRun", session.id, approval.approval),
      true,
    );
    const result = await phase("finished");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "実行完了\n");
    assert.equal(
      await readFile(observed, "utf8"),
      "[two words, , @unchanged, -Xmx1m, 日本語]",
    );
  },
);

test(
  "PATHのランチャー経由でJavaが動く環境でもJAVA_HOMEの実JDKで停止点を調べる",
  { skip, timeout: 35000 },
  async (context) => {
    const runtime = javaRuntime();
    assert(runtime);
    const git = execFileSync("/bin/sh", ["-c", "command -v git"], {
      encoding: "utf8",
    }).trim();
    const { request, session, prepare, phase, scratch } = await fixture(
      context,
      javaDebugSource,
    );
    const launchers = join(scratch, "launchers");
    await mkdir(launchers);
    await symlink(git, join(launchers, "git"));
    await writeFile(
      join(launchers, "java"),
      '#!/bin/sh\nexec "$JAVA_HOME/bin/java" "$@"\n',
      { mode: 0o700 },
    );
    vi.stubEnv("PATH", launchers);
    vi.stubEnv("JAVA_HOME", dirname(dirname(runtime.executable)));
    execFileSync("java", ["--describe-module", "jdk.jdi"], { stdio: "ignore" });
    const approval = await prepare({ mode: "debug" });
    assert.equal(approval.executable, runtime.executable);
    assert.equal(request("startJavaRun", session.id, approval.approval), true);
    const paused = await phase("paused");
    assert.equal(paused.pause?.frames[0]?.line, 6);
    assert.deepEqual(request("runningPrograms"), [
      {
        sessionId: session.id,
        sessionName: session.name,
        worktree: session.cwd,
        executionId: paused.id,
        runner: "java",
        mode: "debug",
        path,
        phase: "paused",
      },
    ]);
    assert.equal(request("stopJavaRun", session.id, paused.id), true);
    assert.equal((await phase("finished")).stopped, true);
  },
);

for (const location of [
  "元のリポジトリ",
  "作業ツリーへのリンク",
  "実パスに区切り文字があるリンク",
  "元のリポジトリと名前が似た別ディレクトリ",
] as const) {
  test(
    `一時保存先が ${location} のときに実パスを検査してから Java を起動する`,
    { skip, timeout: 35000 },
    async (context) => {
      const content = `package example;
import java.nio.file.Path;
public class Example {
  public static void main(String[] args) throws Exception {
    System.out.println(Path.of(System.getProperty("java.class.path")).toRealPath());
  }
}
`;
      const { request, session, prepare, phase, scratch } = await fixture(
        context,
        content,
      );
      const systemTemporary = await realpath("/tmp");
      const externalTemporary = join(scratch, "repo-temporary");
      let requested = session.repo;
      if (location === "作業ツリーへのリンク") {
        const pathInsideWorktree = join(session.cwd, "temporary");
        await mkdir(pathInsideWorktree);
        requested = join(scratch, "worktree-temporary");
        await symlink(pathInsideWorktree, requested);
      } else if (location === "実パスに区切り文字があるリンク") {
        const pathWithSeparator = join(scratch, "classpath:temporary");
        await mkdir(pathWithSeparator);
        requested = join(scratch, "linked-temporary");
        await symlink(pathWithSeparator, requested);
      } else if (location === "元のリポジトリと名前が似た別ディレクトリ") {
        await mkdir(externalTemporary);
        requested = externalTemporary;
      }
      vi.stubEnv("TMPDIR", requested);
      const launch = await prepare();
      assert.equal(request("startJavaRun", session.id, launch.approval), true);
      const result = await phase("finished");
      assert.equal(
        result.exitCode,
        0,
        JSON.stringify({ error: result.error, stderr: result.stderr }),
      );
      const staging = dirname(result.stdout.trim());
      const approvedTemporary =
        requested === externalTemporary
          ? await realpath(externalTemporary)
          : systemTemporary;
      assert.equal(dirname(staging), approvedTemporary);
    },
  );
}

test(
  "アーカイブしたセッションを戻しても以前の起動確認を再利用できない",
  { skip },
  async (context) => {
    const { request, session, prepare, state } = await fixture(context);
    const review = await prepare();
    await request("archive", session.id, true);
    await request("archive", session.id, false);
    assert.equal(request("startJavaRun", session.id, review.approval), false);
    assert.equal(state(), undefined);
    assert.notEqual((await prepare()).approval, review.approval);
  },
);

test(
  "他のセッションと置き換えられた確認を拒否し、保存版が変わったら実行しない",
  { skip, timeout: 35000 },
  async (context) => {
    const { request, session, prepare, phase } = await fixture(context);
    const replaced = await prepare();
    const checked = await prepare({ args: ["expected"] });
    assert.equal(request("startJavaRun", session.id, replaced.approval), false);
    assert.equal(request("startJavaRun", "other", checked.approval), false);
    const entered = deferred<void>();
    const release = deferred<void>();
    const gate = withWorktreeLock(session.cwd, async () => {
      entered.resolve();
      await release.promise;
    });
    await entered.promise;
    try {
      assert.equal(request("startJavaRun", session.id, checked.approval), true);
      await writeFile(join(session.cwd, path), source + "// changed\n");
    } finally {
      release.resolve();
      await gate;
    }
    assert.equal((await phase("finished")).error, "changed");
    assert.equal(request("startJavaRun", session.id, checked.approval), false);
    await assert.rejects(readFile(join(session.cwd, "observed.txt")), {
      code: "ENOENT",
    });
  },
);

test(
  "読み取り待ちの起動確認は新しい確認に譲り、画面の再読込で準備中の実行を止める",
  { skip, timeout: 15_000 },
  async (context) => {
    const { request, session, service, phase, prepare, state } =
      await fixture(context);
    const releaseReview = deferred<void>();
    const reviewGate = withWorktreeLock(
      session.cwd,
      () => releaseReview.promise,
    );
    const displaced = request("prepareJavaRun", session.id, path, {
      mode: "run",
      args: [],
      breakpoints: [],
      version: fileTextVersion(source),
    });
    const retained = prepare({ args: ["replacement"] });
    releaseReview.resolve();
    await reviewGate;
    assert.deepEqual(await displaced, { kind: "changed" });
    const review = await retained;

    const releaseLaunch = deferred<void>();
    const launchGate = withWorktreeLock(
      session.cwd,
      () => releaseLaunch.promise,
    );
    try {
      assert.equal(request("startJavaRun", session.id, review.approval), true);
      assert.equal(state()?.phase, "compiling");
      assert.equal(service.hasJavaRuns, true);
      service.resetJavaRunRequests();
      assert.equal(state()?.phase, "stopping");
    } finally {
      releaseLaunch.resolve();
      await launchGate;
    }
    assert.equal((await phase("finished")).stopped, true);
    assert.equal(service.hasJavaRuns, false);
    assert.equal(request("startJavaRun", session.id, review.approval), false);
    await assert.rejects(readFile(join(session.cwd, "observed.txt")), {
      code: "ENOENT",
    });
  },
);

test(
  "確認したJDKが起動前に見つからなくなったら実行せず、新規の確認でもJDKを求める",
  { skip, timeout: 15_000 },
  async (context) => {
    const { request, session, prepare, phase, scratch } =
      await fixture(context);
    const review = await prepare();
    const isolatedPath = join(scratch, "without-jdk");
    const git = execFileSync("/bin/sh", ["-c", "command -v git"], {
      encoding: "utf8",
    }).trim();
    await mkdir(isolatedPath);
    await symlink(git, join(isolatedPath, "git"));
    vi.stubEnv("PATH", isolatedPath);
    vi.stubEnv("JAVA_HOME", undefined);
    assert.equal(request("startJavaRun", session.id, review.approval), true);
    assert.equal((await phase("finished")).error, "changed");
    assert.deepEqual(
      await request("prepareJavaRun", session.id, path, {
        mode: "run",
        args: [],
        breakpoints: [],
        version: fileTextVersion(source),
      }),
      { kind: "jdk" },
    );
    await assert.rejects(readFile(join(session.cwd, "observed.txt")), {
      code: "ENOENT",
    });
  },
);

test(
  "アーカイブ済みの確認、保存版が異なる確認、一時保存先を用意できない実行を区別する",
  { skip, timeout: 15_000 },
  async (context) => {
    const { request, session, prepare, phase, scratch } =
      await fixture(context);
    const options = {
      mode: "run",
      args: [],
      breakpoints: [],
      version: fileTextVersion(source),
    };
    await request("archive", session.id, true);
    assert.deepEqual(
      await request("prepareJavaRun", session.id, path, options),
      { kind: "changed" },
    );
    await request("archive", session.id, false);
    assert.deepEqual(
      await request("prepareJavaRun", session.id, path, {
        ...options,
        version: "0".repeat(64),
      }),
      { kind: "changed" },
    );
    const review = await prepare();
    vi.stubEnv("TMPDIR", join(scratch, "missing-temporary-directory"));
    assert.equal(request("startJavaRun", session.id, review.approval), true);
    const stopped = await phase("finished");
    assert.equal(stopped.error, "process");
    assert.equal(stopped.exitCode, undefined);
    assert.equal(stopped.stdout, "");
    await assert.rejects(readFile(join(session.cwd, "observed.txt")), {
      code: "ENOENT",
    });
  },
);

test(
  "確認後に別の実行を開始した場合は、待っていたJavaの承認を消費して起動を拒否する",
  { skip, timeout: 15_000 },
  async (context) => {
    const { service, session, request, prepare, state } =
      await fixture(context);
    const approval = await prepare();
    const nodePath = "keep-running.js";
    const nodeSource =
      'require("node:fs").writeFileSync("node-ready", "yes"); setInterval(() => {}, 1000);';
    await writeFile(join(session.cwd, nodePath), nodeSource);
    const nodePreview = await service.api.prepareNodeRun(session.id, nodePath, {
      mode: "run",
      args: [],
      breakpoints: [],
      version: fileTextVersion(nodeSource),
    });
    assert.equal(nodePreview.kind, "ready");
    const nodeRun = service.api.startNodeRun(session.id, nodePreview.token);
    assert.equal(nodeRun.kind, "started");
    await vi.waitFor(
      async () =>
        assert.equal(
          await readFile(join(session.cwd, "node-ready"), "utf8"),
          "yes",
        ),
      { timeout: 5_000 },
    );
    assert.equal(request("startJavaRun", session.id, approval.approval), false);
    assert.equal(state(), undefined);
    service.api.stopNodeRun(session.id, nodeRun.id);
    await vi.waitFor(
      () =>
        assert.equal(service.api.nodeRunState(session.id)?.phase, "finished"),
      { timeout: 5_000 },
    );
    assert.equal(request("startJavaRun", session.id, approval.approval), false);
    await assert.rejects(readFile(join(session.cwd, "observed.txt")), {
      code: "ENOENT",
    });
  },
);

test(
  "コンパイル待ちの間に保存版が変わったら実行指示を送らない",
  { skip, timeout: 15_000 },
  async (context) => {
    const { request, session, prepare, phase, scratch } =
      await fixture(context);
    const waiting = join(scratch, "compiling");
    const release = join(scratch, "release-compile");
    const started = join(scratch, "execution-started");
    const launcher = await useTestJavaLauncher(
      scratch,
      `const fs = require("node:fs");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  if (line === "start") {
    fs.writeFileSync(${JSON.stringify(started)}, "");
    process.stdout.write("exit\\t0\\n");
  }
});
fs.writeFileSync(${JSON.stringify(waiting)}, process.cwd());
const timer = setInterval(() => {
  if (!fs.existsSync(${JSON.stringify(release)})) return;
  clearInterval(timer);
  process.stdout.write("compiled\\n");
}, 10);
`,
    );
    const approval = await prepare();
    assert.equal(approval.executable, launcher);
    assert.equal(request("startJavaRun", session.id, approval.approval), true);
    const staging = await vi.waitFor(
      async () => {
        const directory = await readFile(waiting, "utf8");
        assert(directory);
        return directory;
      },
      { timeout: 5_000 },
    );
    assert.equal(
      await readFile(join(staging, "source", "Example.java"), "utf8"),
      source,
    );
    await writeFile(
      join(session.cwd, path),
      source + "// saved during compilation\n",
    );
    await writeFile(release, "");
    const result = await phase("finished");
    assert.equal(result.error, "changed");
    assert.equal(result.exitCode, undefined);
    await assert.rejects(access(started), { code: "ENOENT" });
    await assert.rejects(access(staging), { code: "ENOENT" });
  },
);

test(
  "未知の応答の後に正常終了が届いてもデバッグを成功扱いしない",
  { skip },
  async (context) => {
    const { request, session, prepare, phase, scratch } =
      await fixture(context);
    await useTestJavaLauncher(
      scratch,
      String.raw`process.stdout.write("unknown\nexit\t0\n");`,
    );
    const approval = await prepare({ mode: "debug" });
    assert.equal(request("startJavaRun", session.id, approval.approval), true);
    const ended = await phase("finished");
    assert.equal(ended.error, "process");
    assert.equal(ended.stdout, "");
  },
);

test.for([
  {
    stream: "標準出力",
    arguments: ["-Xms4m", "-Xmx2m", "-version"],
    diagnostic: undefined,
  },
  {
    stream: "標準エラー",
    arguments: ["-XX:ThisIsNotAGroveVMFlag", "-version"],
    diagnostic: /Unrecognized VM option/,
  },
] as const)(
  "JVM が $stream に起動失敗を出す場合はデバッグを終了し一時ファイルを回収する",
  { skip, timeout: 35_000 },
  async ({ arguments: javaArguments, diagnostic }, context) => {
    const runtime = javaRuntime();
    assert(runtime);
    const { request, session, prepare, phase, scratch } =
      await fixture(context);
    const stagingFile = join(scratch, "launch-directory");
    const launcher = await useTestJavaLauncher(
      scratch,
      `const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(stagingFile)}, process.cwd());
const result = require("node:child_process").spawnSync(${JSON.stringify(runtime.executable)},
  ${JSON.stringify(javaArguments)}, { stdio: "inherit" });
process.exitCode = result.status ?? 1;
`,
    );
    const approval = await prepare({ mode: "debug" });
    assert.equal(approval.executable, launcher);
    assert.equal(request("startJavaRun", session.id, approval.approval), true);
    const ended = await phase("finished");
    assert.equal(ended.error, "process");
    assert.equal(ended.pause, undefined);
    assert.equal(ended.stdout, "");
    if (diagnostic) assert.match(ended.stderr, diagnostic);
    await assert.rejects(access(await readFile(stagingFile, "utf8")), {
      code: "ENOENT",
    });
    await assert.rejects(access(join(session.cwd, "observed.txt")), {
      code: "ENOENT",
    });
    assert.equal(await readFile(join(session.cwd, path), "utf8"), source);
  },
);

test(
  "コンパイルに失敗すると起動せず、プログラムの終了時は標準出力と標準エラーを別々に返す",
  { skip, timeout: 35000 },
  async (context) => {
    const broken = source.replace(
      "Files.writeString",
      "UnknownType.writeString",
    );
    const { request, session, prepare, phase } = await fixture(context, broken);
    const invalid = await prepare();
    assert.equal(request("startJavaRun", session.id, invalid.approval), true);
    const result = await phase("finished");
    assert.equal(result.error, "compile");
    assert.equal(result.exitCode, undefined);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /UnknownType/);
    await assert.rejects(readFile(join(session.cwd, "observed.txt")), {
      code: "ENOENT",
    });

    const fixed = `package example;
public class Example {
  public static void main(String[] args) {
    System.out.print("🌱".repeat(17000) + "x");
    System.err.println("実行結果");
    System.exit(23);
  }
}
`;
    await writeFile(join(session.cwd, path), fixed);
    const corrected = await prepare({ version: fileTextVersion(fixed) });
    assert.equal(request("startJavaRun", session.id, corrected.approval), true);
    const finished = await phase("finished");
    assert.equal(finished.exitCode, 23);
    assert.equal(finished.error, undefined);
    assert.equal(finished.clipped, true);
    assert.equal(finished.stdout, "🌱".repeat(16_383) + "x");
    assert.equal(finished.stderr, "実行結果\n");
  },
);

test(
  "利用者が起動確認を取り消すと実行できず、実行中は別の確認を始められない",
  { skip, timeout: 35000 },
  async (context) => {
    const waiting = `package example;
public class Example {
  public static void main(String[] args) throws Exception {
    Thread.sleep(60_000);
  }
}
`;
    const { request, session, prepare, phase, state } = await fixture(
      context,
      waiting,
    );
    const cancelled = await prepare();
    request("cancelJavaRunReview", session.id, cancelled.approval);
    assert.equal(
      request("startJavaRun", session.id, cancelled.approval),
      false,
    );
    assert.equal(state(), undefined);
    const approved = await prepare();
    assert.equal(request("startJavaRun", session.id, approved.approval), true);
    const active = await phase("running");
    assert.deepEqual(
      await request("prepareJavaRun", session.id, path, {
        mode: "run",
        args: [],
        breakpoints: [],
        version: fileTextVersion(waiting),
      }),
      { kind: "busy" },
    );
    assert.equal(request("stopJavaRun", session.id, cancelled.approval), false);
    assert.equal(request("stopJavaRun", session.id, active.id), true);
    assert.equal((await phase("finished")).stopped, true);
  },
);

test(
  "停止したフレームからだけステップでき、同じ保存版の行とローカル変数を返す",
  { skip, timeout: 35000 },
  async (context) => {
    const debugValues = javaDebugSource.replace(
      "int input = 7;",
      'int input = 7; String large = "a".repeat(200_000); String sample = "短い値";',
    );
    const { request, session, prepare, phase, state } = await fixture(
      context,
      debugValues,
    );
    const checked = await prepare({ mode: "debug", breakpoints: [7, 1000] });
    assert.equal(request("startJavaRun", session.id, checked.approval), true);
    const first = await phase("paused");
    assert(first.pause);
    assert.deepEqual(first.breakpoints, [
      { line: 7, bound: true },
      { line: 1000, bound: false },
    ]);
    assert.deepEqual(first.pause.frames[0].location, {
      session: session.id,
      path,
      line: 7,
      version: checked.version,
    });
    assert.deepEqual(
      first.pause.frames[0].variables.find(
        (variable) => variable.name === "input",
      ),
      { name: "input", value: "7" },
    );
    assert.deepEqual(
      first.pause.frames[0].variables.find(
        (variable) => variable.name === "large",
      ),
      { name: "large", value: "java.lang.String" },
    );
    assert.deepEqual(
      first.pause.frames[0].variables.find(
        (variable) => variable.name === "sample",
      ),
      { name: "sample", value: '"短い値"' },
    );
    assert.equal(
      request("moveJavaRun", session.id, first.id, first.pause.id, "into"),
      true,
    );
    assert.equal(
      request("moveJavaRun", session.id, first.id, first.pause.id, "continue"),
      false,
    );
    const second = await phase("paused");
    assert(second.pause && second.pause.id !== first.pause.id);
    assert.equal(second.pause.frames[0].method, "example.Example.calculate");
    assert.equal(second.pause.frames[0].line, 12);
    assert.deepEqual(
      second.pause.frames[0].variables.find(
        (variable) => variable.name === "value",
      ),
      { name: "value", value: "7" },
    );
    await writeFile(join(session.cwd, path), javaDebugSource + "// changed\n");
    const original = second.pause.frames[0].location;
    assert(original);
    assert.equal(await request("readWorktreeLocation", original), undefined);
    assert.equal(
      request(
        "moveJavaRun",
        session.id,
        second.id,
        second.pause.id,
        "continue",
      ),
      true,
    );
    assert.equal((await phase("finished")).stdout, "15:\n");
    assert.equal(state()?.pause, undefined);
  },
);

test(
  "Java の停止点でローカル変数を展開してインスタンスのフィールドを読む",
  { skip, timeout: 35000 },
  async (context) => {
    const code = `package example;
public class Example {
  int quantity = 42;
  public static void main(String[] args) {
    Example order = new Example();
    System.out.println(order.quantity);
  }
}
`;
    const { request, session, prepare, phase, state } = await fixture(
      context,
      code,
    );
    const approval = await prepare({ mode: "debug", breakpoints: [6] });
    assert.equal(request("startJavaRun", session.id, approval.approval), true);
    const { id, pause } = await phase("paused");
    assert(pause);
    const order = pause.frames[0].variables.find(
      ({ name }) => name === "order",
    );
    assert(order && "reference" in order, "停止中の order を展開できる");
    assert.deepEqual(
      await request(
        "inspectJavaRunValue",
        session.id,
        id,
        pause.id,
        order.reference,
        0,
      ),
      {
        kind: "values",
        values: [
          { name: "quantity", value: "42", declaringType: "example.Example" },
        ],
      },
    );
    assert.equal(state()?.pause?.id, pause.id);
  },
);

test(
  "停止中のリストを展開し、要素と内部フィールドを調べる",
  { skip, timeout: 35_000 },
  async (context) => {
    const code = `package example;
import java.util.*;
public class Example {
  public static void main(String[] args) {
    var normalObject = new Object();
    var single = List.of("only");
    var pair = List.of("left", normalObject);
    var empty = List.of();
    var three = List.of("one", "two", "three");
    var nullable = java.util.stream.Stream.of("one", null).toList();
    var longList = List.of(java.util.stream.IntStream.range(0, 25)
        .mapToObj(index -> "item-" + index).toArray(String[]::new));
    System.out.println("ready"); // stop
  }
}
`;
    const { request, session, prepare, phase, inspectLocal } = await fixture(
      context,
      code,
    );
    const line =
      code.split("\n").findIndex((line) => line.includes("// stop")) + 1;
    const approval = await prepare({ mode: "debug", breakpoints: [line] });
    assert.equal(request("startJavaRun", session.id, approval.approval), true);
    const paused = await phase("paused");
    assert(paused.pause);
    const { frames } = paused.pause;
    const referenceOf = (name: string) => {
      const reference = frames[0].variables.find(
        (value) => value.name === name,
      )?.reference;
      assert(reference !== undefined, name);
      return reference;
    };
    const inspect = (name: string, offset = 0, view?: "fields") =>
      inspectLocal(paused, name, offset, view);
    assert.deepEqual(await inspect("single"), {
      kind: "values",
      listElements: true,
      values: [{ name: "[0]", value: '"only"' }],
    });
    const pair = await inspect("pair");
    assert(pair.kind === "values" && pair.listElements);
    assert.equal(pair.values.length, 2);
    assert.deepEqual(pair.values[0], { name: "[0]", value: '"left"' });
    assert.equal(pair.values[1].name, "[1]");
    assert.equal(pair.values[1].reference, referenceOf("normalObject"));
    const fields = await inspect("single", 0, "fields");
    assert(fields.kind === "values" && !fields.listElements);
    assert.deepEqual(fields.values.map(({ name }) => name).sort(), [
      "e0",
      "e1",
    ]);
    assert.deepEqual(await inspect("single", 2), { kind: "unavailable" });
    assert.deepEqual(await inspect("empty"), {
      kind: "values",
      listElements: true,
      values: [],
    });
    assert.deepEqual(await inspect("three"), {
      kind: "values",
      listElements: true,
      values: [
        { name: "[0]", value: '"one"' },
        { name: "[1]", value: '"two"' },
        { name: "[2]", value: '"three"' },
      ],
    });
    assert.deepEqual(await inspect("nullable"), {
      kind: "values",
      listElements: true,
      values: [
        { name: "[0]", value: '"one"' },
        { name: "[1]", value: "null" },
      ],
    });
    assert.deepEqual(await inspect("longList"), {
      kind: "values",
      listElements: true,
      values: Array.from({ length: 24 }, (_, index) => ({
        name: `[${index}]`,
        value: `"item-${index}"`,
      })),
      nextOffset: 24,
    });
    assert.deepEqual(await inspect("longList", 24), {
      kind: "values",
      listElements: true,
      values: [{ name: "[24]", value: '"item-24"' }],
    });
    assert.deepEqual(await inspect("longList", 26), { kind: "unavailable" });
    const listNFields = await inspect("three", 0, "fields");
    assert(listNFields.kind === "values" && !listNFields.listElements);
    assert.deepEqual(listNFields.values.map(({ name }) => name).sort(), [
      "allowNulls",
      "elements",
    ]);
  },
);

test(
  "ArrayList の要素だけを読み、再開と停止で古い読み取りを失効させる",
  { skip, timeout: 35_000 },
  async (context) => {
    const code = `package example;
import java.util.*;
public class Example {
  static class CustomList extends ArrayList<Object> {
    int size = 1;
    Object[] elementData = { "custom" };
    int sizeCalls;
    int getCalls;
    int toStringCalls;
    @Override public int size() {
      sizeCalls++;
      throw new AssertionError("size called");
    }
    @Override public Object get(int index) {
      getCalls++;
      throw new AssertionError("get called");
    }
    @Override public String toString() {
      toStringCalls++;
      throw new AssertionError("toString called");
    }
  }
  public static void main(String[] args) {
    var empty = new ArrayList<>(4096);
    var list = new ArrayList<>(4096);
    list.add("first");
    list.add(null);
    list.add(list);
    for (int index = 3; index < 25; index++) list.add("item-" + index);
    var custom = new CustomList();
    var wrapped = Arrays.asList("wrapped");
    var many = new ArrayList<>();
    for (int index = 0; index < 1050; index++) many.add(new Object());
    System.out.println("first"); // before
    list.set(0, "changed");
    System.out.println("second"); // after
  }
}
`;
    const { request, session, prepare, phase, move, state, inspectLocal } =
      await fixture(context, code);
    const at = (marker: string) =>
      code.split("\n").findIndex((line) => line.includes(marker)) + 1;
    const approval = await prepare({
      mode: "debug",
      breakpoints: [at("// before"), at("// after")],
    });
    assert.equal(request("startJavaRun", session.id, approval.approval), true);
    const first = await phase("paused");
    assert(first.pause);
    const list = first.pause.frames[0].variables.find(
      ({ name }) => name === "list",
    );
    assert(list?.reference);
    const expected = Array.from({ length: 24 }, (_, index) => ({
      name: `[${index}]`,
      value: `"item-${index}"`,
    }));
    assert.deepEqual(await inspectLocal(first, "list"), {
      kind: "values",
      listElements: true,
      values: [
        { name: "[0]", value: '"first"' },
        { name: "[1]", value: "null" },
        { name: "[2]", value: list.value, reference: list.reference },
        ...expected.slice(3),
      ],
      nextOffset: 24,
    });
    assert.deepEqual(await inspectLocal(first, "list", 24), {
      kind: "values",
      listElements: true,
      values: [{ name: "[24]", value: '"item-24"' }],
    });
    assert.deepEqual(await inspectLocal(first, "empty"), {
      kind: "values",
      listElements: true,
      values: [],
    });
    assert.deepEqual(await inspectLocal(first, "list", 26), {
      kind: "unavailable",
    });
    const fields = await inspectLocal(first, "custom");
    assert(fields.kind === "values" && !fields.listElements);
    assert(
      fields.values.some(
        ({ name, value, declaringType }) =>
          name === "size" &&
          value === "1" &&
          declaringType === "example.Example$CustomList",
      ),
    );
    for (const name of ["sizeCalls", "getCalls", "toStringCalls"]) {
      assert.deepEqual(
        fields.values.find((field) => field.name === name),
        { name, value: "0", declaringType: "example.Example$CustomList" },
      );
    }
    const wrapped = await inspectLocal(first, "wrapped");
    assert(wrapped.kind === "values" && !wrapped.listElements);
    assert(wrapped.values.some(({ name }) => name === "a"));
    const references = new Set<number>();
    let limited = false;
    for (let offset = 0; offset < 1050; offset += 24) {
      const page = await inspectLocal(first, "many", offset);
      assert(page.kind === "values" && page.listElements);
      for (const value of page.values) {
        if (value.reference !== undefined) references.add(value.reference);
        if (value.referenceLimited) limited = true;
      }
    }
    assert(limited);
    assert(references.size > 0 && references.size <= 1024);
    const beforeMove = inspectLocal(first, "list");
    assert.equal(move(first, "continue"), true);
    assert.deepEqual(await beforeMove, { kind: "stale" });
    const second = await phase("paused");
    assert(second.pause && second.pause.id !== first.pause.id);
    assert.deepEqual(await inspectLocal(first, "list"), { kind: "stale" });
    const current = await inspectLocal(second, "list");
    assert(current.kind === "values" && current.listElements);
    assert.deepEqual(current.values[0], { name: "[0]", value: '"changed"' });
    await vi.waitFor(() => assert.equal(state()?.stdout, "first\n"), {
      timeout: 5_000,
    });
    const beforeStop = inspectLocal(second, "list", 0, "fields");
    assert.equal(request("stopJavaRun", session.id, second.id), true);
    assert.deepEqual(await beforeStop, { kind: "stale" });
    const ended = await phase("finished");
    assert.equal(ended.stopped, true);
    assert.equal(ended.stdout, "first\n");
    assert.equal(ended.stderr, "");
  },
);

test(
  "復元中の ArrayList に内部配列がない場合はフィールドで状態を確かめられる",
  { skip, timeout: 35_000 },
  async (context) => {
    const code = `package example;
import java.io.*;
import java.util.ArrayList;
public class Example {
  static class Payload implements Serializable {
    ArrayList<Payload> owner;
    private void readObject(ObjectInputStream input) throws Exception {
      input.defaultReadObject();
      var restoring = owner;
      System.out.println("restoring"); // stop
    }
  }
  public static void main(String[] args) throws Exception {
    var original = new ArrayList<Payload>();
    var payload = new Payload();
    original.add(payload);
    payload.owner = original;
    var buffer = new ByteArrayOutputStream();
    try (var output = new ObjectOutputStream(buffer)) { output.writeObject(original); }
    try (var input = new ObjectInputStream(new ByteArrayInputStream(buffer.toByteArray()))) {
      var restored = (ArrayList<?>) input.readObject();
      System.out.println(restored.size());
    }
  }
}
`;
    const { request, session, prepare, phase, move, inspectLocal } =
      await fixture(context, code);
    const line =
      code.split("\n").findIndex((line) => line.includes("// stop")) + 1;
    const approval = await prepare({ mode: "debug", breakpoints: [line] });
    assert.equal(request("startJavaRun", session.id, approval.approval), true);
    const paused = await phase("paused");
    const fields = await inspectLocal(paused, "restoring");
    assert(fields.kind === "values" && !fields.listElements);
    assert(
      fields.values.some(({ name, value }) => name === "size" && value === "1"),
    );
    assert(
      fields.values.some(
        ({ name, value }) => name === "elementData" && value === "null",
      ),
    );
    assert.equal(move(paused, "continue"), true);
    const ended = await phase("finished");
    assert.equal(ended.exitCode, 0);
    assert.equal(ended.stdout, "restoring\n1\n");
  },
);

test(
  "this、隠れた親クラスのフィールドと配列を現在の停止から読み、再開すると参照を失効させる",
  { skip, timeout: 35000 },
  async (context) => {
    const code = `package example;
class Base {
  private int count = 5;
  static int staticOnly = 9;
}
public class Example extends Base {
  int count = 91;
  Object[] elements = new Object[1053];
  Example self = this;
  int[] primitive = { 8, 9 };
  Object[] empty = {};
  Example() {
    for (int index = 0; index < elements.length; index++) elements[index] = new Object();
    elements[1] = this;
    elements[2] = null;
  }
  void inspect() {
    System.out.println(count); // first
    count++;
    System.out.println(count); // second
  }
  @Override public String toString() { throw new AssertionError("toString called"); }
  public static void main(String[] args) { new Example().inspect(); }
}
`;
    const { request, session, prepare, phase, move, state } = await fixture(
      context,
      code,
    );
    const at = (marker: string) =>
      code.split("\n").findIndex((line) => line.includes(marker)) + 1;
    const approval = await prepare({
      mode: "debug",
      breakpoints: [at("// first"), at("// second")],
    });
    assert.equal(request("startJavaRun", session.id, approval.approval), true);
    const first = await phase("paused");
    assert(first.pause);
    const receiver = first.pause.frames[0].variables.find(
      ({ name }) => name === "this",
    );
    assert(receiver?.reference !== undefined);
    assert.equal(
      first.pause.frames[1].variables.some(({ name }) => name === "this"),
      false,
    );
    async function inspect(run: JavaRunState, reference: number, offset = 0) {
      assert(run.pause);
      return (await request(
        "inspectJavaRunValue",
        session.id,
        run.id,
        run.pause.id,
        reference,
        offset,
      )) as JavaValueInspection;
    }
    const fields = await inspect(first, receiver.reference);
    assert(fields.kind === "values");
    assert.deepEqual(
      fields.values
        .filter(({ name }) => name === "count")
        .sort((a, b) => a.value.localeCompare(b.value)),
      [
        { name: "count", value: "5", declaringType: "example.Base" },
        { name: "count", value: "91", declaringType: "example.Example" },
      ],
    );
    assert.equal(
      fields.values.some(({ name }) => name === "staticOnly"),
      false,
    );
    assert.equal(
      fields.values.find(({ name }) => name === "self")?.reference,
      receiver.reference,
    );
    const primitive = fields.values.find(
      ({ name }) => name === "primitive",
    )?.reference;
    const empty = fields.values.find(({ name }) => name === "empty")?.reference;
    const elements = fields.values.find(
      ({ name }) => name === "elements",
    )?.reference;
    assert(
      primitive !== undefined && empty !== undefined && elements !== undefined,
    );
    assert.deepEqual(await inspect(first, primitive), {
      kind: "values",
      values: [
        { name: "[0]", value: "8" },
        { name: "[1]", value: "9" },
      ],
    });
    assert.deepEqual(await inspect(first, empty), {
      kind: "values",
      values: [],
    });
    assert.deepEqual(await inspect(first, primitive, 3), {
      kind: "unavailable",
    });
    assert.deepEqual(await inspect(first, receiver.reference, 77), {
      kind: "unavailable",
    });
    assert.deepEqual(await inspect(first, 1024), { kind: "unavailable" });
    const start = await inspect(first, elements);
    assert(start.kind === "values");
    assert.equal(start.nextOffset, 24);
    assert.equal(start.values.length, 24);
    assert.equal(start.values[1].reference, receiver.reference);
    assert.deepEqual(start.values[2], { name: "[2]", value: "null" });
    assert.equal(start.values.at(-1)?.name, "[23]");
    const last = await inspect(first, elements, 1050);
    assert(last.kind === "values");
    assert.equal(last.nextOffset, undefined);
    assert.deepEqual(
      last.values.map(({ name }) => name),
      ["[1050]", "[1051]", "[1052]"],
    );
    const registered = new Set<number>();
    for (const value of [
      ...first.pause.frames.flatMap(({ variables }) => variables),
      ...fields.values,
      ...start.values,
      ...last.values,
    ])
      if (value.reference !== undefined) registered.add(value.reference);
    for (let offset = 24; offset < 1050; offset += 24) {
      const page = await inspect(first, elements, offset);
      assert(page.kind === "values");
      for (const { reference } of page.values)
        if (reference !== undefined) registered.add(reference);
    }
    assert.equal(registered.size, 1024);
    const capped = await inspect(first, elements, 1032);
    assert(capped.kind === "values");
    assert(capped.values.some(({ referenceLimited }) => referenceLimited));
    assert.deepEqual(await inspect(first, elements, 1050), last);
    assert.equal(state()?.pause?.id, first.pause.id);
    assert.equal(state()?.stdout, "");
    assert.equal(state()?.stderr, "");

    const beforeMove = inspect(first, elements);
    assert.equal(move(first, "continue"), true);
    assert.deepEqual(await beforeMove, { kind: "stale" });
    const second = await phase("paused");
    assert(second.pause && second.pause.id !== first.pause.id);
    assert.deepEqual(await inspect(first, elements), { kind: "stale" });
    const current = second.pause.frames[0].variables.find(
      ({ name }) => name === "this",
    )?.reference;
    assert(current !== undefined);
    const updated = await inspect(second, current);
    assert(updated.kind === "values");
    assert.equal(
      updated.values.find(
        ({ name, declaringType }) =>
          name === "count" && declaringType === "example.Example",
      )?.value,
      "92",
    );
    const beforeStop = inspect(second, current);
    assert.equal(request("stopJavaRun", session.id, second.id), true);
    assert.deepEqual(await beforeStop, { kind: "stale" });
    const finished = await phase("finished");
    assert.equal(finished.stopped, true);
    assert.equal(finished.stdout, "91\n");
    assert.equal(finished.stderr, "");
  },
);

test(
  "長いパッケージ名でも継承階層で同名のフィールドの宣言元を見分けられる",
  { skip, timeout: 35000 },
  async (context) => {
    const namespace = `p${"a".repeat(240)}`;
    const code = `package ${namespace};
class Parent {
  Object value = new Object();
}
public class Example extends Parent {
  Object value = new Object();
  public static void main(String[] args) {
    Example node = new Example();
    System.out.println(node.value);
  }
}
`;
    const { request, session, prepare, phase } = await fixture(context, code);
    const approval = await prepare({ mode: "debug", breakpoints: [9] });
    assert.equal(request("startJavaRun", session.id, approval.approval), true);
    const paused = await phase("paused");
    assert(paused.pause);
    const node = paused.pause.frames[0].variables.find(
      ({ name }) => name === "node",
    );
    assert(node?.reference !== undefined);
    const result = (await request(
      "inspectJavaRunValue",
      session.id,
      paused.id,
      paused.pause.id,
      node.reference,
      0,
    )) as JavaValueInspection;
    assert(result.kind === "values");
    const owners = result.values
      .filter(({ name }) => name === "value")
      .map(({ declaringType }) => declaringType);
    assert.equal(owners.length, 2);
    assert.notEqual(owners[0], owners[1]);
    assert(owners.some((owner) => owner?.includes(".Example")));
    assert(owners.some((owner) => owner?.includes(".Parent")));
    assert(owners.every((owner) => owner && owner.length <= 240));
  },
);

async function waitForJvmStop(pid: number) {
  await vi.waitFor(async () => {
    if (process.platform === "linux") {
      // 代表スレッドの停止後も JDWP が再開要求に応答できる間がある。
      const tasks = `/proc/${pid}/task`;
      const threads = await readdir(tasks);
      assert(threads.length > 0);
      for (const tid of threads) {
        const stat = await readFile(join(tasks, tid, "stat"), "utf8");
        assert.equal(stat[stat.lastIndexOf(")") + 2], "T");
      }
      assert.deepEqual(new Set(await readdir(tasks)), new Set(threads));
      return;
    }
    const state = execFileSync("/bin/ps", ["-p", String(pid), "-o", "stat="], {
      encoding: "utf8",
      timeout: 1_000,
    });
    assert.match(state.trim(), /^T/);
  });
}

test.for([
  {
    moment: "リストの取得中",
    reading: true,
    error: "inspectionTimeout",
  },
  {
    moment: "リストの取得後",
    reading: false,
    error: "debugger",
  },
] as const)(
  "$moment に JVM が応答しなくなると再開待ちを終了する",
  { skip, timeout: 35_000 },
  async ({ reading, error }, context) => {
    const code = `package example;
import java.nio.file.*;
public class Example {
  public static void main(String[] args) throws Exception {
    Files.writeString(Path.of("jvm.pid"), Long.toString(ProcessHandle.current().pid()));
    var list = new java.util.ArrayList<>(java.util.List.of("waiting"));
    System.out.println(list.size());
  }
}
`;
    const { request, session, prepare, phase, state, move, inspectLocal } =
      await fixture(context, code);
    const approval = await prepare({ mode: "debug", breakpoints: [7] });
    assert.equal(request("startJavaRun", session.id, approval.approval), true);
    const paused = await phase("paused");
    const pid = Number(await readFile(join(session.cwd, "jvm.pid"), "utf8"));
    assert(Number.isSafeInteger(pid) && pid > 1 && (await liveProcess(pid)));
    const displayed = await inspectLocal(paused, "list");
    assert(displayed.kind === "values" && displayed.listElements);
    try {
      process.kill(pid, "SIGSTOP");
      await waitForJvmStop(pid);
      const pending = reading ? inspectLocal(paused, "list") : undefined;
      assert.equal(move(paused, "continue"), true);
      if (pending) assert.deepEqual(await pending, { kind: "stale" });
      const startedResuming = state();
      await vi.waitFor(() => assert.equal(state()?.phase, "finished"), {
        timeout: 7000,
      });
      assert.equal(state()?.error, error);
      assert.equal(state()?.stdout, "");
      assert.equal(await liveProcess(pid), false);
      assert(
        startedResuming &&
          "resuming" in startedResuming &&
          startedResuming.resuming,
      );
    } finally {
      // Never leave the fixture's JVM suspended if the application misses its timeout.
      if (await liveProcess(pid)) process.kill(pid, "SIGKILL");
    }
  },
);

test(
  "未捕捉の例外を投げた時点の値を調べ、再開後に JVM の終了コードを受け取る",
  { skip, timeout: 35000 },
  async (context) => {
    const code = `package example;
public class Example {
  public static void main(String[] args) {
    int total = 17;
    throw new IllegalStateException("total: " + total);
  }
}
`;
    const { request, session, prepare, phase, move } = await fixture(
      context,
      code,
    );
    assert.throws(
      () =>
        request("prepareJavaRun", session.id, path, {
          mode: "run",
          args: [],
          breakpoints: [],
          version: fileTextVersion(code),
          exceptionStop: "uncaught",
        }),
      /引数が不正/,
    );
    const approval = await prepare({
      mode: "debug",
      exceptionStop: "uncaught",
    });
    assert.equal(approval.exceptionStop, "uncaught");
    assert.equal(request("startJavaRun", session.id, approval.approval), true);
    const paused = await phase("paused");
    assert(paused.pause?.exception);
    assert.equal(
      paused.pause.exception.type,
      "java.lang.IllegalStateException",
    );
    assert.equal(paused.pause.exception.caught, false);
    assert.equal(paused.pause.exception.thread.name, "main");
    assert.match(paused.pause.exception.thread.id, /^\d+$/);
    assert.deepEqual(paused.pause.frames[0].location, {
      session: session.id,
      path,
      line: 5,
      version: approval.version,
    });
    assert.deepEqual(
      paused.pause.frames[0].variables.find(({ name }) => name === "total"),
      {
        name: "total",
        value: "17",
      },
    );
    assert.equal(move(paused, "continue"), true);
    const finished = await phase("finished");
    assert.equal(finished.exitCode, 1);
    assert.equal(finished.pause, undefined);
    assert.match(finished.stderr, /IllegalStateException: total: 17/);
  },
);

const caughtExceptionSource = `package example;
public class Example {
  public static void main(String[] args) throws InterruptedException {
    Thread worker = new Thread(Example::calculate, args[0]);
    worker.start(); worker.join();
    fail();
  }
  static void calculate() {
    String amount = "bad input";
    try {
      Integer.parseInt(amount);
    } catch (NumberFormatException handled) {
      System.out.println("handled");
    }
  }
  static void fail() {
    try {
      throw new IllegalStateException("failed");
    } finally {
      System.out.println("cleaned");
    }
  }
}
`;

for (const exceptionStop of ["caught", "all"] as const) {
  test(
    `行停止点からのステップ中に別スレッドの捕捉あり例外で止まり、finally の再投出を選んだ条件で扱う（${exceptionStop}）`,
    { skip, timeout: 35000 },
    async (context) => {
      const { request, session, prepare, phase, move } = await fixture(
        context,
        caughtExceptionSource,
      );
      const threadName = exceptionStop === "caught" ? "main" : "report-worker";
      const approval = await prepare({
        mode: "debug",
        args: [threadName],
        breakpoints: [5],
        exceptionStop,
      });
      assert.equal(
        request("startJavaRun", session.id, approval.approval),
        true,
      );
      const atBreakpoint = await phase("paused");
      assert(atBreakpoint.pause);
      assert.equal(atBreakpoint.pause.exception, undefined);
      assert.equal(atBreakpoint.pause.frames[0].location?.line, 5);
      assert.equal(move(atBreakpoint, "over"), true);

      const duringStep = await phase("paused");
      assert(duringStep.pause?.exception);
      const caughtInWorker = duringStep.pause.exception;
      assert.equal(caughtInWorker.type, "java.lang.NumberFormatException");
      assert.equal(caughtInWorker.caught, true);
      assert.equal(caughtInWorker.thread.name, threadName);
      assert.equal(duringStep.pause.frames[0].location, undefined);
      const userFrame = duringStep.pause.frames.find(
        ({ location }) => !!location,
      );
      assert.equal(userFrame?.location?.line, 11);
      assert.equal(
        userFrame?.variables.find(({ name }) => name === "amount")?.value,
        '"bad input"',
      );
      assert.equal(
        request(
          "moveJavaRun",
          session.id,
          duringStep.id,
          atBreakpoint.pause.id,
          "continue",
        ),
        false,
      );
      const nextAction = exceptionStop === "all" ? "over" : "continue";
      assert.equal(move(duringStep, nextAction), true);
      if (nextAction === "over") {
        const catchEntry = await phase("paused");
        assert(catchEntry.pause);
        assert.equal(catchEntry.pause.exception, undefined);
        assert.equal(
          catchEntry.pause.frames[0].method,
          "example.Example.calculate",
        );
        assert.equal(catchEntry.pause.frames[0].location?.line, 12);
        assert.equal(move(catchEntry, "continue"), true);
      }

      const beforeFinally = await phase("paused");
      assert(beforeFinally.pause?.exception);
      const caughtBeforeFinally = beforeFinally.pause.exception;
      assert.equal(caughtBeforeFinally.type, "java.lang.IllegalStateException");
      assert.equal(caughtBeforeFinally.caught, true);
      assert.equal(caughtBeforeFinally.thread.name, "main");
      assert.notEqual(caughtBeforeFinally.thread.id, caughtInWorker.thread.id);
      assert.equal(beforeFinally.pause.frames[0].location?.line, 18);
      assert.equal(move(beforeFinally, "continue"), true);
      if (exceptionStop === "all") {
        const rethrow = await phase("paused");
        assert(rethrow.pause && rethrow.pause.id !== beforeFinally.pause.id);
        assert.deepEqual(rethrow.pause.exception, {
          type: "java.lang.IllegalStateException",
          caught: false,
          thread: caughtBeforeFinally.thread,
        });
        assert.equal(move(rethrow, "continue"), true);
      }
      const finished = await phase("finished");
      assert.equal(finished.exitCode, 1);
      assert.equal(finished.stdout, "handled\ncleaned\n");
      assert.match(finished.stderr, /IllegalStateException: failed/);
    },
  );
}

test(
  "別のクラスローダーの処理だけを含むスレッドの例外は停止対象にしない",
  { skip, timeout: 35000 },
  async (context) => {
    const code = `package example;
import java.io.*;
public class Example implements Runnable {
  public static void main(String[] args) throws Exception {
    ClassLoader loader = new ClassLoader(null) {
      protected Class<?> findClass(String name) throws ClassNotFoundException {
        try (InputStream bytes = Example.class.getResourceAsStream("/" + name.replace('.', '/') + ".class")) {
          byte[] data = bytes.readAllBytes();
          return defineClass(name, data, 0, data.length);
        } catch (IOException failure) { throw new ClassNotFoundException(name, failure); }
      }
    };
    Runnable foreign = (Runnable) loader.loadClass("example.Example").getConstructor().newInstance();
    Thread worker = new Thread(foreign, "foreign-worker");
    worker.setUncaughtExceptionHandler((thread, error) -> System.out.println(thread.getName()));
    worker.start(); worker.join();
    throw new UnsupportedOperationException("own exception");
  }
  public void run() { throw new IllegalArgumentException("foreign exception"); }
}
`;
    const { request, session, prepare, phase, move } = await fixture(
      context,
      code,
    );
    const approval = await prepare({
      mode: "debug",
      exceptionStop: "uncaught",
    });
    assert.equal(request("startJavaRun", session.id, approval.approval), true);
    const paused = await phase("paused");
    assert(paused.pause);
    assert.equal(paused.pause.exception?.thread.name, "main");
    assert.equal(
      paused.pause.exception?.type,
      "java.lang.UnsupportedOperationException",
    );
    assert.equal(paused.pause.frames[0].location?.line, 17);
    assert.equal(move(paused, "continue"), true);
    assert.equal((await phase("finished")).stdout, "foreign-worker\n");
  },
);

test(
  "表示範囲より深い呼び出し元も照合し、無名のスレッドの例外を ID で識別できる",
  { skip, timeout: 35000 },
  async (context) => {
    const javaVersion = Number.parseInt(javaRuntime()?.version ?? "", 10);
    const worker =
      javaVersion >= 21
        ? "Thread.ofVirtual().unstarted(Example::write)"
        : 'new Thread(Example::write, "")';
    const code = `package example;
import java.io.*;
public class Example {
  public static void main(String[] args) throws InterruptedException {
    Thread worker = ${worker};
    worker.start(); worker.join();
  }
  static void write() {
    Object value = new Object();
    for (int level = 0; level < 160; level++) value = new Object[] { value };
    try {
      new ObjectOutputStream(new ByteArrayOutputStream()).writeObject(value);
    } catch (IOException expected) {
      System.out.println("could not serialize");
    }
  }
}
`;
    const { request, session, prepare, phase, move } = await fixture(
      context,
      code,
    );
    const approval = await prepare({ mode: "debug", exceptionStop: "caught" });
    assert.equal(request("startJavaRun", session.id, approval.approval), true);
    for (let inspected = 0; inspected < 100; inspected++) {
      const paused = await phase("paused");
      assert(paused.pause?.exception);
      if (paused.pause.exception.type === "java.io.NotSerializableException") {
        assert.equal(paused.pause.exception.thread.name, "");
        assert.match(paused.pause.exception.thread.id, /^\d+$/);
        assert.equal(paused.pause.frames.length, 12);
        assert(
          paused.pause.frames.slice(0, -1).every(({ location }) => !location),
        );
        const sourceFrame = paused.pause.frames.at(-1);
        assert(sourceFrame && sourceFrame.index > 12);
        assert.deepEqual(
          paused.pause.frames.slice(0, -1).map(({ index }) => index),
          [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
        );
        assert.deepEqual(sourceFrame?.location, {
          session: session.id,
          path,
          line: 12,
          version: approval.version,
        });
        assert.equal(
          sourceFrame?.variables.find(({ name }) => name === "value")?.value,
          "java.lang.Object[] (1)",
        );
        assert.equal(request("stopJavaRun", session.id, paused.id), true);
        assert.equal((await phase("finished")).stopped, true);
        return;
      }
      assert.equal(move(paused, "continue"), true);
    }
    assert.fail(
      "深いコールスタックで起きた NotSerializableException が届きませんでした",
    );
  },
);

const childSource = `package example;
import java.nio.file.*;
public class Example {
  public static void main(String[] args) throws Exception {
    Files.writeString(Path.of("jvm.pid"), Long.toString(ProcessHandle.current().pid()));
    var child = new ProcessBuilder("sleep", "300").start();
    Files.writeString(Path.of("child.pid"), Long.toString(child.pid()));
    Thread.sleep(300_000);
  }
}
`;

test(
  "Javaの終了を確認できない間は実行枠と一時ファイルを保持し、再確認で解放する",
  { skip, timeout: 35_000 },
  async (context) => {
    const code = `package example;
import java.nio.file.*;
public class Example {
  public static void main(String[] args) throws Exception {
    Files.writeString(Path.of("class-directory"), System.getProperty("java.class.path"));
    Files.writeString(Path.of("launcher-id"), Long.toString(ProcessHandle.current().parent().orElseThrow().pid()));
    Thread.sleep(60_000);
  }
}
`;
    const { service, session, request, prepare, phase, state } = await fixture(
      context,
      code,
    );
    const approval = await prepare();
    assert.equal(request("startJavaRun", session.id, approval.approval), true);
    const running = await phase("running");
    const group = await vi.waitFor(
      async () => {
        const pid = Number(
          await readFile(join(session.cwd, "launcher-id"), "utf8"),
        );
        assert(Number.isSafeInteger(pid) && pid > 1);
        return pid;
      },
      { timeout: 10_000 },
    );
    const staging = dirname(
      await readFile(join(session.cwd, "class-directory"), "utf8"),
    );
    const kill = process.kill.bind(process);
    assert.equal(kill(-group, 0), true);
    const fault = vi
      .spyOn(process, "kill")
      .mockImplementation((pid, signal) => {
        if (pid === -group && signal === 0)
          throw Object.assign(Error("Group query denied"), { code: "EPERM" });
        return kill(pid, signal);
      });
    try {
      assert.equal(request("stopJavaRun", session.id, running.id), true);
      await vi.waitFor(() => assert.equal(state()?.error, "cleanup"), {
        timeout: 5_000,
      });
      assert.equal(service.hasUnconfirmedJavaExit, true);
      assert.equal(service.hasJavaRuns, true);
      assert.equal(state()?.phase, "stopping");
      await access(staging);
      assert.deepEqual(
        await request("prepareJavaRun", session.id, path, {
          mode: "run",
          args: [],
          breakpoints: [],
          version: fileTextVersion(code),
        }),
        { kind: "busy" },
      );
      await service.retryJavaRunCleanup();
      assert.equal(state()?.error, "cleanup");
    } finally {
      fault.mockRestore();
    }
    await service.retryJavaRunCleanup();
    const finished = await phase("finished");
    assert.equal(finished.stopped, true);
    assert.equal(finished.error, undefined);
    assert.equal(service.hasUnconfirmedJavaExit, false);
    assert.equal(service.hasJavaRuns, false);
    await assert.rejects(access(staging), { code: "ENOENT" });
    assert.notEqual((await prepare()).approval, approval.approval);
  },
);

test(
  "Javaが正常終了して一時領域の削除だけに失敗した場合は終了コードと障害を両方返す",
  { skip: skip || process.getuid?.() === 0, timeout: 35_000 },
  async (context) => {
    const code = `package example;
import java.nio.file.*;
public class Example {
  public static void main(String[] args) throws Exception {
    Files.writeString(Path.of("class-directory"), System.getProperty("java.class.path"));
    while (!Files.exists(Path.of("finish"))) Thread.sleep(10);
    System.out.println("処理完了");
  }
}
`;
    const { session, request, scratch, prepare, phase } = await fixture(
      context,
      code,
    );
    const temporary = join(scratch, "temporary");
    await mkdir(temporary);
    vi.stubEnv("TMPDIR", temporary);
    const approval = await prepare();
    assert.equal(request("startJavaRun", session.id, approval.approval), true);
    const classDirectory = await vi.waitFor(
      async () => {
        const directory = await readFile(
          join(session.cwd, "class-directory"),
          "utf8",
        );
        assert(directory);
        return directory;
      },
      { timeout: 10_000 },
    );
    const staging = dirname(classDirectory);
    assert.equal(dirname(staging), await realpath(temporary));
    await chmod(temporary, 0o500);
    try {
      await writeFile(join(session.cwd, "finish"), "");
      const finished = await phase("finished");
      assert.equal(finished.exitCode, 0);
      assert.equal(finished.stdout, "処理完了\n");
      assert.equal(finished.error, "process");
      await access(staging);
    } finally {
      await chmod(temporary, 0o700);
    }
    assert.notEqual((await prepare()).approval, approval.approval);
  },
);

test(
  "例外で停止した JVM が直後に終了しても子孫を回収し、古い停止を操作できない",
  { skip, timeout: 35000 },
  async (context) => {
    const code = childSource.replace(
      "Thread.sleep(300_000);",
      'throw new IllegalStateException("failed");',
    );
    const { request, session, prepare, phase, move } = await fixture(
      context,
      code,
    );
    const approval = await prepare({
      mode: "debug",
      exceptionStop: "uncaught",
    });
    assert.equal(request("startJavaRun", session.id, approval.approval), true);
    const paused = await phase("paused");
    assert(paused.pause);
    assert.equal(
      paused.pause.exception?.type,
      "java.lang.IllegalStateException",
    );
    const jvm = Number(await readFile(join(session.cwd, "jvm.pid"), "utf8"));
    const child = Number(
      await readFile(join(session.cwd, "child.pid"), "utf8"),
    );
    assert(Number.isSafeInteger(jvm) && jvm > 1 && (await liveProcess(jvm)));
    assert(
      Number.isSafeInteger(child) && child > 1 && (await liveProcess(child)),
    );
    process.kill(jvm, "SIGKILL");
    const finished = await phase("finished");
    assert.equal(finished.pause, undefined);
    assert.equal(await liveProcess(child), false);
    assert.equal(move(paused, "continue"), false);
    assert.deepEqual(
      await request(
        "inspectJavaRunValue",
        session.id,
        paused.id,
        paused.pause.id,
        1,
        0,
      ),
      { kind: "stale" },
    );
  },
);

async function liveProcess(pid: number) {
  if (process.platform === "linux") {
    try {
      const stat = await readFile(`/proc/${pid}/stat`, "utf8");
      return (
        stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z"
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

for (const cause of ["停止操作", "停止中の JVM の異常終了"] as const) {
  test(
    `${cause}の後に同じグループの子孫が残らず、次の実行を止めない`,
    { skip, timeout: 35000 },
    async (context) => {
      const { request, session, prepare, phase } = await fixture(
        context,
        childSource,
      );
      const approved = await prepare({ mode: "debug", breakpoints: [8] });
      assert.equal(
        request("startJavaRun", session.id, approved.approval),
        true,
      );
      const stopped = await phase("paused");
      const jvm = Number(await readFile(join(session.cwd, "jvm.pid"), "utf8"));
      const child = Number(
        await readFile(join(session.cwd, "child.pid"), "utf8"),
      );
      assert(Number.isSafeInteger(jvm) && jvm > 1 && (await liveProcess(jvm)));
      assert(
        Number.isSafeInteger(child) && child > 1 && (await liveProcess(child)),
      );
      if (cause === "停止操作")
        assert.equal(request("stopJavaRun", session.id, stopped.id), true);
      else process.kill(jvm, "SIGKILL");
      const result = await phase("finished");
      assert.equal(result.stopped, cause === "停止操作" ? true : undefined);
      assert.equal(await liveProcess(jvm), false);
      assert.equal(await liveProcess(child), false);
      const newer = await prepare({ mode: "debug", breakpoints: [] });
      assert.equal(request("startJavaRun", session.id, newer.approval), true);
      assert.equal(request("stopJavaRun", session.id, result.id), false);
      const next = await phase("paused");
      assert.notEqual(next.id, stopped.id);
      assert.equal(request("stopJavaRun", session.id, next.id), true);
      await phase("finished");
    },
  );
}

test(
  "別のクラスローダーで読み込んだ同名クラスには停止点を登録しない",
  { skip, timeout: 35000 },
  async (context) => {
    const content = `package example;
import java.io.*;
public class Example {
  public static void main(String[] args) throws Exception {
    ClassLoader loader = new ClassLoader(null) {
      protected Class<?> findClass(String name) throws ClassNotFoundException {
        try (InputStream bytes = Example.class.getResourceAsStream("/" + name.replace('.', '/') + ".class")) {
          byte[] data = bytes.readAllBytes();
          return defineClass(name, data, 0, data.length);
        } catch (IOException failure) { throw new ClassNotFoundException(name, failure); }
      }
    };
    loader.loadClass("example.Example").getMethod("marker").invoke(null);
    marker();
  }
  public static void marker() {
    System.out.println("marker");
  }
}
`;
    const { request, session, prepare, phase } = await fixture(
      context,
      content,
    );
    const approval = await prepare({ mode: "debug", breakpoints: [17] });
    assert.equal(request("startJavaRun", session.id, approval.approval), true);
    const paused = await phase("paused");
    assert(paused.pause);
    assert.equal(paused.pause.frames[0].line, 17);
    assert.equal(paused.pause.frames[1].method, "example.Example.main");
    assert.equal(
      request(
        "moveJavaRun",
        session.id,
        paused.id,
        paused.pause.id,
        "continue",
      ),
      true,
    );
    assert.equal((await phase("finished")).stdout, "marker\nmarker\n");
  },
);
