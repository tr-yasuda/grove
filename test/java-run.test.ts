import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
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
  JavaRunOptions,
  JavaRunPreview,
  JavaRunState,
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
  return { service, session, request, prepare, phase, state, scratch };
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
      assert.equal(result.exitCode, 0, result.stderr);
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
