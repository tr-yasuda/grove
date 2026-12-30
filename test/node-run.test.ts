import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import { expect, test, vi, type TestContext } from "vitest";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import * as worktreeQueue from "../src/modules/git/serialize.ts";
import { InspectorConnection } from "../src/modules/nodeRun/inspectorConnection.ts";
import { ownsLocalInspector } from "../src/platform/inspectorOwner.ts";
import { Service } from "../src/service.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const filename = "src/実行 sample.mjs";

function shellArgument(argument: string) {
  return "'" + argument.replaceAll("'", "'\"'\"'") + "'";
}

async function installNodeLauncher(temporary: string, script: string) {
  const bin = join(temporary, "bin");
  const executable = join(bin, "node");
  await mkdir(bin);
  await writeFile(executable, `#!/bin/sh\n${script}\n`, { mode: 0o700 });
  vi.stubEnv("PATH", bin + delimiter + process.env.PATH);
  return executable;
}

async function launchProfiledNodeWithCoverage(temporary: string) {
  const coverageDirectory = process.env.NODE_V8_COVERAGE;
  if (!coverageDirectory) return;
  // Grove passes a restricted environment to the inspected executable.
  // The test launcher opts the child into V8 coverage without changing it.
  await installNodeLauncher(
    temporary,
    `export NODE_V8_COVERAGE=${shellArgument(coverageDirectory)}
exec ${shellArgument(process.execPath)} "$@"`,
  );
}

async function setup(context: TestContext, source: string, script = filename) {
  const temporary = await mkdtemp(join(tmpdir(), "grove-node-run-"));
  const repository = join(temporary, "repo");
  const service = new Service(join(temporary, "grove.sqlite"), () => {});
  context.onTestFinished(async () => {
    try {
      await service.shutdown();
    } finally {
      service.store.db.close();
      vi.unstubAllEnvs();
      await rm(temporary, { recursive: true, force: true });
    }
  });
  vi.stubEnv("ADE_WORKTREES", join(temporary, "trees"));
  await mkdir(join(repository, "src"), { recursive: true });
  await writeFile(join(repository, script), source);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  const { id, cwd } = await service.api.create(repository, "Node.js");
  return {
    api: service.api,
    service,
    id,
    cwd,
    version: fileTextVersion(source),
    temporary,
  };
}

async function startDebug(context: TestContext, source: string) {
  const { api, id, version } = await setup(context, source);
  const preview = await api.prepareNodeRun(id, filename, {
    version,
    mode: "debug",
    args: [],
    breakpoints: [],
  });
  if (preview.kind !== "ready") throw Error(preview.kind);
  const run = api.startNodeRun(id, preview.token);
  if (run.kind !== "started") throw Error(run.kind);
  const initial = await vi.waitFor(() => {
    const pause = api.nodeRunState(id)?.pause;
    expect(pause).toBeDefined();
    return pause!;
  });
  expect(await api.moveNodeRun(id, run.id, initial.id, "resume")).toBe(true);
  return { api, id, run, initial };
}

function nextDebugPauseOrExit(
  api: Service["api"],
  id: string,
  previousPause?: string,
) {
  return vi.waitFor(
    () => {
      const state = api.nodeRunState(id);
      if (
        state?.phase === "finished" ||
        (state?.pause && state.pause.id !== previousPause)
      )
        return state;
      throw Error("次の停止または終了を待っています。");
    },
    { timeout: 5000 },
  );
}

test("稼働中のプログラムの一覧に実行対象と作業先を出す", async (context) => {
  const { api, id, cwd, version } = await setup(
    context,
    'console.log("diagnostic output"); setInterval(() => {}, 30_000);',
  );
  const preview = await api.prepareNodeRun(id, filename, {
    version,
    mode: "run",
    args: ["sample argument"],
    breakpoints: [],
  });
  if (preview.kind !== "ready") throw Error(preview.kind);
  const run = api.startNodeRun(id, preview.token);
  if (run.kind !== "started") throw Error(run.kind);
  await vi.waitFor(() => {
    expect(api.nodeRunState(id)).toMatchObject({
      phase: "running",
      stdout: "diagnostic output\n",
    });
  });
  expect(api.runningPrograms()).toEqual([
    {
      sessionId: id,
      sessionName: "Node.js",
      worktree: cwd,
      executionId: run.id,
      runner: "node",
      mode: "run",
      path: filename,
      phase: "running",
    },
  ]);
});

test("保存した JavaScript を計測し、実行時の版で上位フレームを開ける", async (context) => {
  const source = [
    'import { setTimeout as delay } from "node:timers/promises";',
    "function calculate() {",
    "  const end = Date.now() + 180;",
    "  let sum = 1;",
    "  while (Date.now() < end) sum = Math.sqrt(sum + 3);",
    "  return sum;",
    "}",
    "console.log(calculate());",
    "await delay(250);",
  ].join("\n");
  const { api, id, cwd, version, temporary } = await setup(context, source);
  await launchProfiledNodeWithCoverage(temporary);
  const preview = await api.prepareNodeRun(id, filename, {
    version,
    mode: "cpu",
    args: [],
    breakpoints: [],
  });
  expect(preview).toMatchObject({ kind: "ready", mode: "cpu" });
  if (preview.kind !== "ready") throw Error(preview.kind);
  expect(api.startNodeRun(id, preview.token).kind).toBe("started");
  const result = await nextDebugPauseOrExit(api, id);
  expect(result).toMatchObject({ phase: "finished", exitCode: 0 });
  const profile = result.cpuProfile;
  if (profile?.kind !== "ready") throw Error("CPU 計測結果がありません。");
  const hot = profile.frames.find(
    (frame) => frame.functionName === "calculate",
  );
  expect(hot?.location).toMatchObject({
    session: id,
    path: filename,
    line: 2,
    version,
  });
  expect(hot?.samples).toBeGreaterThan(20);
  const idle = profile.frames.find((frame) => frame.functionName === "(idle)");
  expect(idle?.samples).toBeGreaterThan(20);
  expect(profile.totalSamples).toBeGreaterThan(hot!.samples);
  expect(
    execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {
      cwd,
      encoding: "utf8",
    }),
  ).toBe("");
});

test("CPU 計測では作業ツリー外の処理や行番号を照合できないソースをリンクにしない", async (context) => {
  const source = [
    'import { externalLines } from "./line-separators.mjs";',
    "const { externalFile } = await import(process.argv[2]);",
    "externalLines();",
    "externalFile();",
  ].join("\n");
  const { api, id, cwd, version, temporary } = await setup(context, source);
  await launchProfiledNodeWithCoverage(temporary);
  const outside = join(temporary, "outside.mjs");
  const inside = "src/line-separators.mjs";
  await writeFile(
    join(cwd, inside),
    "export function externalLines() { const until = Date.now() + 140;\u2028while (Date.now() < until) {} }",
  );
  await writeFile(
    outside,
    "export function externalFile() { const until = Date.now() + 140; while (Date.now() < until) {} }",
  );

  const preview = await api.prepareNodeRun(id, filename, {
    version,
    mode: "cpu",
    args: [outside],
    breakpoints: [],
  });
  if (preview.kind !== "ready") throw Error(preview.kind);
  expect(api.startNodeRun(id, preview.token).kind).toBe("started");
  const result = await nextDebugPauseOrExit(api, id);
  expect(result).toMatchObject({ phase: "finished", exitCode: 0 });
  if (result.cpuProfile?.kind !== "ready")
    throw Error("CPU 計測結果がありません。");
  for (const [functionName, label] of [
    ["externalLines", inside],
    ["externalFile", "outside.mjs"],
  ]) {
    const frame = result.cpuProfile.frames.find(
      (entry) => entry.functionName === functionName,
    );
    expect(frame).toMatchObject({ label, line: 1 });
    expect(frame?.samples).toBeGreaterThan(10);
    expect(frame?.location).toBeUndefined();
  }
});

test("別セッションの同名ファイルの計測を強制停止し、完了した側の結果だけを保持する", async (context) => {
  const source = [
    'import { setTimeout as delay } from "node:timers/promises";',
    "function countDuringProfile() {",
    "  const until = Date.now() + 180;",
    "  while (Date.now() < until) {}",
    "}",
    "countDuringProfile();",
    'console.log("profile-ready", process.pid);',
    "await delay(100);",
  ].join("\n");
  const { api, id, cwd, version, temporary } = await setup(context, source);
  const other = await api.create(join(temporary, "repo"), "別のセッション");
  const helper = [
    'const fs = require("node:fs");',
    'fs.writeFileSync("helper-ready", "yes");',
    'setInterval(() => { if (fs.existsSync("release")) fs.writeFileSync("leftover", "yes"); }, 25);',
  ].join("\n");
  const otherSource = [
    'import { spawn } from "node:child_process";',
    'import { existsSync } from "node:fs";',
    `const helper = ${JSON.stringify(helper)};`,
    'spawn(process.execPath, ["-e", helper], { stdio: "ignore" }).unref();',
    'const leader = setInterval(() => { if (existsSync("helper-ready")) { clearInterval(leader); console.log(process.pid); setInterval(() => {}, 1000); } }, 25);',
  ].join("\n");
  await writeFile(join(other.cwd, filename), otherSource);
  const preview = await api.prepareNodeRun(id, filename, {
    version,
    mode: "cpu",
    args: [],
    breakpoints: [],
  });
  const otherPreview = await api.prepareNodeRun(other.id, filename, {
    version: fileTextVersion(otherSource),
    mode: "cpu",
    args: [],
    breakpoints: [],
  });
  if (preview.kind !== "ready" || otherPreview.kind !== "ready")
    throw Error("両方の作業ツリーで実行内容を確認できません。");
  expect(api.startNodeRun(other.id, preview.token).kind).toBe("changed");
  const otherRun = api.startNodeRun(other.id, otherPreview.token);
  const run = api.startNodeRun(id, preview.token);
  if (run.kind !== "started" || otherRun.kind !== "started")
    throw Error("両方の作業ツリーで実行を開始できません。");

  const beforeStop = await vi.waitFor(() => {
    const state = api.nodeRunState(other.id);
    expect(state?.stdout).toMatch(/^\d+\n$/);
    expect(state).toMatchObject({ phase: "running" });
    return state!;
  });
  expect(api.isRunningProgram(other.id, run.id)).toBe(false);
  expect(api.isRunningProgram(other.id, otherRun.id)).toBe(true);
  expect(api.isRunningProgram(id, otherRun.id)).toBe(false);
  api.stopNodeRun(other.id, run.id);
  expect(api.nodeRunState(other.id)?.phase).toBe("running");
  api.stopNodeRun(other.id, otherRun.id);
  expect(await nextDebugPauseOrExit(api, other.id)).toMatchObject({
    id: otherRun.id,
    phase: "finished",
    stopped: true,
    exitSignal: "SIGKILL",
    cpuProfile: { kind: "discarded" },
  });
  expect(() => process.kill(Number(beforeStop.stdout), 0)).toThrow(
    expect.objectContaining({ code: "ESRCH" }),
  );
  await writeFile(join(other.cwd, "release"), "yes");
  const completed = await nextDebugPauseOrExit(api, id);
  expect(completed).toMatchObject({ id: run.id, exitCode: 0 });
  if (completed.cpuProfile?.kind !== "ready")
    throw Error("完了したセッションの CPU 計測結果がありません。");
  expect(completed.cpuProfile.frames).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        functionName: "countDuringProfile",
        location: { session: id, path: filename, line: 2, version },
      }),
    ]),
  );
  await wait(180);
  await expect(access(join(other.cwd, "leftover"))).rejects.toMatchObject({
    code: "ENOENT",
  });

  const git = (workspace: string) =>
    execFileSync(
      "git",
      [
        "-c",
        "core.quotePath=false",
        "status",
        "--porcelain",
        "--untracked-files=all",
      ],
      { cwd: workspace, encoding: "utf8" },
    );
  expect(git(cwd)).toBe("");
  expect(git(other.cwd).split("\n").filter(Boolean).sort()).toEqual(
    [` M "${filename}"`, "?? helper-ready", "?? release"].sort(),
  );
});

test("Node.js が自然終了した直後でも、結果を表示する前の停止を受け付ける", async (context) => {
  const helper = [
    'const fs = require("node:fs");',
    'const check = setInterval(() => { if (fs.existsSync("release")) clearInterval(check); }, 15);',
    "setTimeout(() => process.exit(), 3000).unref();",
  ].join("\n");
  const source = [
    'import { spawn } from "node:child_process";',
    `spawn(process.execPath, ["-e", ${JSON.stringify(helper)}], { detached: true, stdio: ["ignore", "inherit", "ignore"] }).unref();`,
    "const until = Date.now() + 180;",
    "while (Date.now() < until) {}",
  ].join("\n");
  const { api, id, cwd, version } = await setup(context, source);
  const preview = await api.prepareNodeRun(id, filename, {
    version,
    mode: "cpu",
    args: [],
    breakpoints: [],
  });
  if (preview.kind !== "ready") throw Error(preview.kind);
  const run = api.startNodeRun(id, preview.token);
  if (run.kind !== "started") throw Error(run.kind);
  const release = join(cwd, "release");
  try {
    await vi.waitFor(() =>
      expect(api.nodeRunState(id)?.phase).toBe("stopping"),
    );
    api.stopNodeRun(id, run.id);
    await writeFile(release, "yes");
    expect(await nextDebugPauseOrExit(api, id)).toMatchObject({
      phase: "finished",
      exitCode: 0,
      cpuProfile: { kind: "discarded" },
    });
  } finally {
    await writeFile(release, "yes");
  }
});

test("先に受け付けた保存を待ち、保存で版が変わった行へのリンクを表示しない", async (context) => {
  const source = [
    'import { unchanged } from "./unchanged.mjs";',
    'import { changed } from "./changed.mjs";',
    "function measure() {}",
    "measure();",
    "unchanged();",
    "changed();",
  ].join("\n");
  const { api, id, cwd, version, temporary } = await setup(context, source);
  const unchangedPath = "src/unchanged.mjs";
  const unchangedSource = "export function unchanged() {}\n";
  const unchangedVersion = fileTextVersion(unchangedSource);
  await writeFile(join(cwd, unchangedPath), unchangedSource);
  const changedPath = "src/changed.mjs";
  const sampledDependencyVersion = fileTextVersion(
    "export function changed() { return 0; }\n",
  );
  await writeFile(
    join(cwd, changedPath),
    "export function changed() { return 1; }\n",
  );

  const payload = {
    totalSamples: 6,
    frames: [
      {
        functionName: "measure",
        label: filename,
        line: 3,
        samples: 3,
        source: { path: filename, versions: [version] },
      },
      {
        functionName: "unchanged",
        label: unchangedPath,
        line: 1,
        samples: 2,
        source: { path: unchangedPath, versions: [unchangedVersion] },
      },
      {
        functionName: "changed",
        label: changedPath,
        line: 1,
        samples: 1,
        source: { path: changedPath, versions: [sampledDependencyVersion] },
      },
    ],
  };
  await installNodeLauncher(
    temporary,
    `printf '%s' ${shellArgument(JSON.stringify(payload))} >&3`,
  );
  const preview = await api.prepareNodeRun(id, filename, {
    version,
    mode: "cpu",
    args: [],
    breakpoints: [],
  });
  if (preview.kind !== "ready") throw Error(preview.kind);
  const run = api.startNodeRun(id, preview.token);
  if (run.kind !== "started") throw Error(run.kind);

  const updatedSource = "// 計測後の保存\n" + source;
  const releaseSave = deferred<void>();
  const queueWorktree = worktreeQueue.withWorktreeLock;
  const held = queueWorktree(cwd, () => releaseSave.promise);
  const saved = api.write(id, filename, source, updatedSource);
  let saveReleased = false;
  const finishSave = async () => {
    saveReleased = true;
    releaseSave.resolve();
    await Promise.all([held, saved]);
  };
  context.onTestFinished(finishSave);

  const profileQueued = deferred<"queued">();
  const profileReadStarted = vi.fn();
  const completion = nextDebugPauseOrExit(api, id);
  try {
    const observeProfile = vi.spyOn(worktreeQueue, "withWorktreeLock");
    try {
      observeProfile.mockImplementation((workspace, readProfile) => {
        const pending = queueWorktree(workspace, () => {
          profileReadStarted(saveReleased);
          return readProfile();
        });
        profileQueued.resolve("queued");
        return pending;
      });
      context.onTestFinished(() => {
        observeProfile.mockRestore();
      });
      expect(await Promise.race([profileQueued.promise, completion])).toBe(
        "queued",
      );
      expect(observeProfile).toHaveBeenCalledWith(cwd, expect.any(Function));
      expect(api.nodeRunState(id)?.phase).toBe("stopping");
      expect(profileReadStarted).not.toHaveBeenCalled();
      expect(await readFile(join(cwd, filename), "utf8")).toBe(source);
    } finally {
      observeProfile.mockRestore();
    }
  } finally {
    await finishSave();
  }
  expect(await readFile(join(cwd, filename), "utf8")).toBe(updatedSource);
  const result = await completion;
  expect(profileReadStarted).toHaveBeenCalledExactlyOnceWith(true);
  expect(result).toMatchObject({ phase: "finished", exitCode: 0 });
  expect(result.cpuProfile).toEqual({
    kind: "ready",
    totalSamples: 6,
    frames: [
      { functionName: "measure", label: filename, line: 3, samples: 3 },
      {
        functionName: "unchanged",
        label: unchangedPath,
        line: 1,
        samples: 2,
        location: {
          session: id,
          path: unchangedPath,
          line: 1,
          version: unchangedVersion,
        },
      },
      { functionName: "changed", label: changedPath, line: 1, samples: 1 },
    ],
  });
});

test("確認した保存版を作業ツリー直下から引数配列で実行し、出力と終了コードを返す", async (context) => {
  const { api, id, cwd, version } = await setup(
    context,
    "console.log(JSON.stringify([process.cwd(), ...process.argv.slice(2)])); process.exitCode = 7;\n",
  );
  const args = ["two words", "", "--inspect", "日本語$(printf no)"];
  const prepared = await api.prepareNodeRun(id, filename, {
    version,
    mode: "run",
    args,
    breakpoints: [],
  });
  expect(prepared).toMatchObject({ kind: "ready", cwd, path: filename, args });
  if (prepared.kind !== "ready") throw Error(prepared.kind);
  expect(api.nodeRunState(id)).toBeUndefined();
  expect(await api.startNodeRun(id, prepared.token)).toMatchObject({
    kind: "started",
  });
  await vi.waitFor(
    () => {
      const state = api.nodeRunState(id);
      expect(state).toMatchObject({ phase: "finished", exitCode: 7 });
      expect(JSON.parse(state!.stdout)).toEqual([cwd, ...args]);
    },
    { timeout: 5000 },
  );
}, 10000);

test("長い出力の末尾を保持し、絵文字や端末の制御シーケンスの断片を表示しない", async (context) => {
  const { api, id, version } = await setup(
    context,
    [
      'process.stdout.write("🌲" + "x".repeat(32_766) + "\\n");',
      'process.stderr.write("\\u001b[31mwarning\\u001b[0m\\n");',
    ].join("\n"),
  );
  const preview = await api.prepareNodeRun(id, filename, {
    version,
    mode: "run",
    args: [],
    breakpoints: [],
  });
  if (preview.kind !== "ready") throw Error(preview.kind);
  const run = api.startNodeRun(id, preview.token);
  if (run.kind !== "started") throw Error(run.kind);

  expect(await nextDebugPauseOrExit(api, id)).toMatchObject({
    id: run.id,
    phase: "finished",
    exitCode: 0,
    stdout: "x".repeat(32_766) + "\n",
    stderr: "warning\n",
    clipped: true,
  });
});

test("作業ツリーを待っている開始を取り消し、同じ作業ツリーで新しい承認から実行できる", async (context) => {
  const { api, id, cwd, service, version } = await setup(
    context,
    'import { writeFileSync } from "node:fs"; writeFileSync("started", process.argv[2]);',
  );
  const options = {
    version,
    mode: "run" as const,
    args: ["cancelled"],
    breakpoints: [],
  };
  const preview = await api.prepareNodeRun(id, filename, options);
  if (preview.kind !== "ready") throw Error(preview.kind);

  await worktreeQueue.withWorktreeLock(cwd, async () => {
    const run = api.startNodeRun(id, preview.token);
    if (run.kind !== "started") throw Error(run.kind);
    expect(service.hasActiveNodeRuns).toBe(true);
    expect(await api.prepareNodeRun(id, filename, options)).toEqual({
      kind: "busy",
    });
    api.stopNodeRun(id, run.id);
  });
  expect(await nextDebugPauseOrExit(api, id)).toMatchObject({
    phase: "finished",
    stopped: true,
    stdout: "",
    stderr: "",
  });
  expect(service.hasActiveNodeRuns).toBe(false);
  await expect(access(join(cwd, "started"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(api.startNodeRun(id, preview.token)).toEqual({ kind: "changed" });

  const retry = await api.prepareNodeRun(id, filename, {
    ...options,
    args: ["retried"],
  });
  if (retry.kind !== "ready") throw Error(retry.kind);
  expect(api.startNodeRun(id, retry.token).kind).toBe("started");
  expect(await nextDebugPauseOrExit(api, id)).toMatchObject({
    phase: "finished",
    exitCode: 0,
  });
  expect(await readFile(join(cwd, "started"), "utf8")).toBe("retried");
});

test("画面を離れたとき、作業ツリー待ちの確認も既に表示した確認も無効になる", async (context) => {
  const { api, id, cwd, service, version } = await setup(
    context,
    'console.log("confirmed");',
  );
  const options = { version, mode: "run" as const, args: [], breakpoints: [] };
  const shown = await api.prepareNodeRun(id, filename, options);
  if (shown.kind !== "ready") throw Error(shown.kind);
  api.cancelNodeRunPreview(id, shown.token);
  expect(api.startNodeRun(id, shown.token)).toEqual({ kind: "changed" });

  const beforeReload = await api.prepareNodeRun(id, filename, options);
  if (beforeReload.kind !== "ready") throw Error(beforeReload.kind);
  service.cancelNodeRuns();
  expect(api.startNodeRun(id, beforeReload.token)).toEqual({ kind: "changed" });

  let waiting: ReturnType<typeof api.prepareNodeRun> | undefined;
  await worktreeQueue.withWorktreeLock(cwd, async () => {
    waiting = api.prepareNodeRun(id, filename, options);
    service.cancelNodeRuns();
  });
  expect(await waiting).toEqual({ kind: "changed" });
  expect(api.nodeRunState(id)).toBeUndefined();

  const reopened = await api.prepareNodeRun(id, filename, options);
  if (reopened.kind !== "ready") throw Error(reopened.kind);
  api.cancelNodeRunPreview(id, shown.token);
  expect(api.startNodeRun(id, reopened.token).kind).toBe("started");
  expect(await nextDebugPauseOrExit(api, id)).toMatchObject({
    phase: "finished",
    stdout: "confirmed\n",
    exitCode: 0,
  });
});

test("アーカイブされたセッションは古い承認で開始できず、復元後も再確認を求める", async (context) => {
  const { api, id, version } = await setup(context, 'console.log("restored");');
  const options = {
    version,
    mode: "run" as const,
    args: [],
    breakpoints: [],
  };
  const preview = await api.prepareNodeRun(id, filename, options);
  if (preview.kind !== "ready") throw Error(preview.kind);
  api.archive(id, true);
  expect(api.startNodeRun(id, preview.token)).toEqual({ kind: "changed" });
  expect(await api.prepareNodeRun(id, filename, options)).toEqual({
    kind: "changed",
  });
  expect(api.nodeRunState(id)).toBeUndefined();

  api.archive(id, false);
  expect(api.startNodeRun(id, preview.token)).toEqual({ kind: "changed" });
  const restored = await api.prepareNodeRun(id, filename, options);
  if (restored.kind !== "ready") throw Error(restored.kind);
  expect(api.startNodeRun(id, restored.token).kind).toBe("started");
  expect(await nextDebugPauseOrExit(api, id)).toMatchObject({
    phase: "finished",
    stdout: "restored\n",
    exitCode: 0,
  });
});

test("通常実行や CPU 計測へのデバッグ設定の混入を起動確認で拒否する", async (context) => {
  const { api, id, version } = await setup(
    context,
    'console.log("unreachable");',
  );
  const options = { version, args: [] };
  expect(
    await api.prepareNodeRun(id, filename, {
      ...options,
      mode: "run",
      breakpoints: [1],
    }),
  ).toEqual({ kind: "changed" });
  expect(
    await api.prepareNodeRun(id, filename, {
      ...options,
      mode: "cpu",
      breakpoints: [],
      pauseOnExceptions: "all",
    }),
  ).toEqual({ kind: "changed" });
  expect(api.nodeRunState(id)).toBeUndefined();
});

test(
  "未捕捉の例外だけで停止し、再開後に実際の終了コードを返す",
  { timeout: 15000 },
  async (context) => {
    const source = [
      'debugger; try { throw new Error("caught"); } catch {}',
      'console.log("caught exception passed");',
      'throw new Error("uncaught");',
    ].join("\n");
    const script = "src/例外.cjs";
    const { api, id, version } = await setup(context, source, script);
    const options = {
      version,
      mode: "debug" as const,
      args: [],
      breakpoints: [99],
      pauseOnExceptions: "uncaught" as const,
    };
    const preview = await api.prepareNodeRun(id, script, options);
    expect(preview).toMatchObject({
      kind: "ready",
      pauseOnExceptions: "uncaught",
    });
    if (preview.kind !== "ready") throw Error(preview.kind);
    const run = api.startNodeRun(id, preview.token);
    if (run.kind !== "started") throw Error(run.kind);
    const entry = await vi.waitFor(() => {
      const state = api.nodeRunState(id);
      const pause = state?.pause;
      expect(state?.breakpoints).toEqual([{ line: 99, bound: false }]);
      expect(pause?.frames[0]?.location).toMatchObject({
        path: script,
        line: 1,
      });
      return pause!;
    });
    expect(await api.moveNodeRun(id, run.id, entry.id, "resume")).toBe(true);
    const exception = await vi.waitFor(() => {
      const state = api.nodeRunState(id);
      expect(state?.pause).toMatchObject({ reason: "exception" });
      expect(state?.pause?.frames[0]?.location).toMatchObject({
        path: script,
        line: 3,
        version,
      });
      expect(state?.stdout).toContain("caught exception passed");
      return state!.pause!;
    });
    expect(await api.moveNodeRun(id, run.id, exception.id, "resume")).toBe(
      true,
    );
    await vi.waitFor(() =>
      expect(api.nodeRunState(id)).toMatchObject({
        phase: "finished",
        exitCode: 1,
      }),
    );
  },
);

test(
  "例外停止の設定を Inspector が拒否したときは利用者のスクリプトを開始しない",
  { timeout: 15000 },
  async (context) => {
    const { api, id, cwd, version } = await setup(
      context,
      'import { writeFileSync } from "node:fs";\nwriteFileSync("ran-script", "ran");\n',
    );
    const request = InspectorConnection.prototype.request;
    const requests = vi.spyOn(InspectorConnection.prototype, "request");
    requests.mockImplementation(function (
      this: InspectorConnection,
      method,
      params,
    ) {
      if (method === "Debugger.setPauseOnExceptions")
        return Promise.reject(Error("例外停止の設定を拒否しました。"));
      return request.call(this, method, params);
    });
    try {
      const preview = await api.prepareNodeRun(id, filename, {
        version,
        mode: "debug",
        args: [],
        breakpoints: [],
        pauseOnExceptions: "all",
      });
      if (preview.kind !== "ready") throw Error(preview.kind);
      expect(api.startNodeRun(id, preview.token)).toMatchObject({
        kind: "started",
      });
      await vi.waitFor(() =>
        expect(api.nodeRunState(id)).toMatchObject({
          phase: "finished",
          error: "exceptionSettings",
          exitSignal: "SIGKILL",
        }),
      );
      expect(requests).toHaveBeenCalledWith("Debugger.setPauseOnExceptions", {
        state: "all",
      });
      expect(
        requests.mock.calls.some(
          ([method]) => method === "Runtime.runIfWaitingForDebugger",
        ),
      ).toBe(false);
      await expect(access(join(cwd, "ran-script"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      requests.mockRestore();
    }
  },
);

test(
  "例外で停止しない設定でも、例外による終了コードを返す",
  { timeout: 15000 },
  async (context) => {
    const script = "src/no-pause.cjs";
    const { api, id, version } = await setup(
      context,
      'throw new Error("uncaught");\n',
      script,
    );
    const preview = await api.prepareNodeRun(id, script, {
      version,
      mode: "debug",
      args: [],
      breakpoints: [],
    });
    expect(preview).toMatchObject({ kind: "ready", pauseOnExceptions: "none" });
    if (preview.kind !== "ready") throw Error(preview.kind);
    const run = api.startNodeRun(id, preview.token);
    if (run.kind !== "started") throw Error(run.kind);
    const entry = await vi.waitFor(() => {
      const pause = api.nodeRunState(id)?.pause;
      expect(pause?.frames[0]?.location).toMatchObject({
        path: script,
        line: 1,
      });
      return pause!;
    });
    expect(await api.moveNodeRun(id, run.id, entry.id, "resume")).toBe(true);
    await vi.waitFor(() => {
      const state = api.nodeRunState(id);
      expect(state).toMatchObject({ phase: "finished", exitCode: 1 });
      expect(state?.stderr).toContain("Error: uncaught");
      expect(state?.pause).toBeUndefined();
    });
  },
);

test.for([
  { control: "再開", action: "resume" },
  { control: "ステップイン", action: "stepInto" },
  { control: "ステップオーバー", action: "stepOver" },
] as const)(
  "起動時の停止より先に静的 import が失敗したときに「$control」で進み、診断を確認できる",
  { timeout: 15000 },
  async ({ action }, context) => {
    const { api, id, version } = await setup(
      context,
      'import "./missing.mjs";\n',
    );
    const preview = await api.prepareNodeRun(id, filename, {
      version,
      mode: "debug",
      args: [],
      breakpoints: [1],
      pauseOnExceptions: "all",
    });
    if (preview.kind !== "ready") throw Error(preview.kind);
    const run = api.startNodeRun(id, preview.token);
    if (run.kind !== "started") throw Error(run.kind);

    let state = await nextDebugPauseOrExit(api, id);
    expect(state.phase).toBe("paused");
    expect(state.pause?.reason).toMatch(/^(exception|promiseRejection)$/);
    expect(state.breakpoints).toEqual([]);
    if (!state.pause) throw Error("例外で停止しませんでした。");
    expect(await api.moveNodeRun(id, run.id, state.pause.id, action)).toBe(
      true,
    );
    state = await nextDebugPauseOrExit(api, id, state.pause.id);
    while (state.pause) {
      expect(await api.moveNodeRun(id, run.id, state.pause.id, "resume")).toBe(
        true,
      );
      state = await nextDebugPauseOrExit(api, id, state.pause.id);
    }
    expect(state).toMatchObject({ phase: "finished", exitCode: 1 });
    expect(state.error).toBeUndefined();
    expect(state.stderr).toContain("ERR_MODULE_NOT_FOUND");
    expect(state.stderr).toContain("missing.mjs");
  },
);

test(
  "すべての例外を選ぶと Node.js 内部の Promise の拒否でも停止する",
  { timeout: 15000 },
  async (context) => {
    const script = "src/async-read.cjs";
    const { api, id, version } = await setup(
      context,
      [
        'const { readFile } = require("node:fs/promises");',
        'process.on("unhandledRejection", () => console.log("rejection listener ran"));',
        'void readFile("missing.json");',
      ].join("\n"),
      script,
    );
    const preview = await api.prepareNodeRun(id, script, {
      version,
      mode: "debug",
      args: [],
      breakpoints: [],
      pauseOnExceptions: "all",
    });
    if (preview.kind !== "ready") throw Error(preview.kind);
    const run = api.startNodeRun(id, preview.token);
    if (run.kind !== "started") throw Error(run.kind);

    const entry = await nextDebugPauseOrExit(api, id);
    expect(entry.pause?.frames[0]?.location).toMatchObject({ path: script });
    if (!entry.pause) throw Error("起動時に停止しませんでした。");
    expect(await api.moveNodeRun(id, run.id, entry.pause.id, "resume")).toBe(
      true,
    );

    let state = await nextDebugPauseOrExit(api, id, entry.pause.id);
    expect(state.pause?.reason).toBe("promiseRejection");
    expect(state.stdout).toBe("");
    while (state.pause) {
      expect(await api.moveNodeRun(id, run.id, state.pause.id, "resume")).toBe(
        true,
      );
      state = await nextDebugPauseOrExit(api, id, state.pause.id);
    }
    expect(state).toMatchObject({
      phase: "finished",
      exitCode: 0,
      stdout: "rejection listener ran\n",
    });
  },
);

test(
  "実際に停止点へ進み、変数を確認してステップ操作の後に終了する",
  { timeout: 15000 },
  async (context) => {
    const source =
      [
        "function calculate(input) {",
        "  const tripled = input * 3;",
        "  const total = tripled + 1;",
        "  return total;",
        "}",
        "process.stderr.write('Waiting for the debugger to disconnect...\\n');",
        "console.log(calculate(7));",
        "//# sourceURL=comment.mjs",
      ].join("\n") + "\n";
    const { api, id, version } = await setup(context, source);
    const preview = await api.prepareNodeRun(id, filename, {
      version,
      mode: "debug",
      args: [],
      breakpoints: [3, 5],
    });
    expect(preview.kind).toBe("ready");
    if (preview.kind !== "ready") throw Error(preview.kind);
    const launch = api.startNodeRun(id, preview.token);
    expect(launch.kind).toBe("started");
    if (launch.kind !== "started") throw Error(launch.kind);
    const pause = (line?: number) =>
      vi.waitFor(
        () => {
          const state = api.nodeRunState(id);
          expect(state?.phase).toBe("paused");
          expect(state?.pause).toBeDefined();
          expect(
            line === undefined
              ? undefined
              : state?.pause?.frames[0]?.location?.line,
          ).toBe(line);
          return state!;
        },
        { timeout: 5000 },
      );
    const initial = await pause();
    expect(initial.breakpoints).toEqual([
      { line: 3, bound: true },
      { line: 5, bound: false },
    ]);
    expect(initial.stdout).toBe("");
    await api.moveNodeRun(id, launch.id, initial.pause!.id, "resume");
    const breakpoint = await pause(3);
    const values = await api.inspectNodeFrame(
      id,
      launch.id,
      breakpoint.pause!.id,
      0,
    );
    expect(values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "tripled", value: "21" }),
      ]),
    );
    expect(breakpoint.pause?.frames[0]?.functionName).toBe("calculate");
    expect(breakpoint.pause?.frames[0]?.location?.version).toBe(version);
    await api.moveNodeRun(id, launch.id, breakpoint.pause!.id, "stepOver");
    const next = await pause(4);
    expect(next.pause!.id).not.toBe(breakpoint.pause!.id);
    expect(
      await api.moveNodeRun(id, launch.id, breakpoint.pause!.id, "resume"),
    ).toBe(false);
    await api.moveNodeRun(id, launch.id, next.pause!.id, "resume");
    await vi.waitFor(
      () =>
        expect(api.nodeRunState(id)).toMatchObject({
          phase: "finished",
          stdout: "22\n",
          exitCode: 0,
        }),
      { timeout: 5000 },
    );
  },
);

test("関数にステップインして引数を読み、ステップアウトで呼び出し元に戻る", async (context) => {
  const source = [
    "function calculate(input) {",
    "  return input * 3;",
    "}",
    "function createReport() {",
    "  const total = calculate(7);",
    "  console.log(total);",
    "}",
    "createReport();",
  ].join("\n");
  const { api, id, version } = await setup(context, source);
  const preview = await api.prepareNodeRun(id, filename, {
    version,
    mode: "debug",
    args: [],
    breakpoints: [5],
  });
  if (preview.kind !== "ready") throw Error(preview.kind);
  const run = api.startNodeRun(id, preview.token);
  if (run.kind !== "started") throw Error(run.kind);
  const entry = await nextDebugPauseOrExit(api, id);
  if (!entry.pause) throw Error("起動時に停止しませんでした。");
  expect(await api.moveNodeRun(id, run.id, entry.pause.id, "resume")).toBe(
    true,
  );
  const caller = await nextDebugPauseOrExit(api, id, entry.pause.id);
  if (!caller.pause) throw Error("呼び出し元で停止しませんでした。");
  expect(caller.pause.frames[0]).toMatchObject({
    functionName: "createReport",
    location: { session: id, path: filename, line: 5, version },
  });
  expect(await api.moveNodeRun(id, run.id, caller.pause.id, "stepInto")).toBe(
    true,
  );

  const called = await nextDebugPauseOrExit(api, id, caller.pause.id);
  if (!called.pause) throw Error("呼び出された関数で停止しませんでした。");
  expect(called.pause.frames[0]).toMatchObject({
    functionName: "calculate",
    location: { session: id, path: filename, line: 2, version },
  });
  expect(await api.inspectNodeFrame(id, run.id, called.pause.id, 0)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: "input", value: "7" }),
    ]),
  );
  expect(await api.moveNodeRun(id, run.id, called.pause.id, "stepOut")).toBe(
    true,
  );

  const returned = await nextDebugPauseOrExit(api, id, called.pause.id);
  if (!returned.pause) throw Error("呼び出し元に戻りませんでした。");
  expect(returned.pause.frames[0]).toMatchObject({
    functionName: "createReport",
    location: { session: id, path: filename, version },
  });
  expect(
    await api.inspectNodeFrame(id, run.id, called.pause.id, 0),
  ).toBeUndefined();
  expect(await api.moveNodeRun(id, run.id, returned.pause.id, "resume")).toBe(
    true,
  );
  expect(await nextDebugPauseOrExit(api, id, returned.pause.id)).toMatchObject({
    phase: "finished",
    stdout: "21\n",
    exitCode: 0,
  });
}, 10000);

test("停止中のフレームでオブジェクトと配列を一段ずつ展開する", async (context) => {
  const { api, id, run } = await startDebug(
    context,
    [
      "function examine(payload) {",
      "  debugger;",
      "  console.log(payload.entries[0].label);",
      "  debugger;",
      "}",
      "examine({ entries: [{ label: '確認済み' }] });",
    ].join("\n"),
  );
  const pause = await vi.waitFor(() => {
    const pause = api.nodeRunState(id)?.pause;
    expect(pause?.frames[0]?.functionName).toBe("examine");
    return pause!;
  });

  const variables = await api.inspectNodeFrame(id, run.id, pause.id, 0);
  const payload = variables?.find(({ name }) => name === "payload");
  expect(payload).toMatchObject({
    value: "Object",
    handle: expect.any(String),
  });
  const expand = (handle: string) =>
    api.inspectNodeValue(id, run.id, pause.id, 0, handle);
  const properties = await expand(payload!.handle!);
  const entries = properties?.properties.find(({ name }) => name === "entries");
  expect(entries).toMatchObject({
    value: "Array(1)",
    handle: expect.any(String),
  });
  const array = await expand(entries!.handle!);
  const first = array?.properties.find(({ name }) => name === "0");
  expect(first?.handle).toEqual(expect.any(String));
  expect(await expand(first!.handle!)).toEqual({
    properties: [{ name: "label", value: '"確認済み"' }],
    truncated: false,
  });
  await api.inspectNodeFrame(id, run.id, pause.id, 1);
  expect(
    await api.inspectNodeValue(id, run.id, pause.id, 1, payload!.handle!),
  ).toBeUndefined();
  expect(await expand(payload!.handle!)).toBeUndefined();

  const freshVariables = await api.inspectNodeFrame(id, run.id, pause.id, 0);
  const fresh = freshVariables?.find(({ name }) => name === "payload")?.handle;
  expect(fresh).toEqual(expect.any(String));
  expect(fresh).not.toBe(payload!.handle);
  expect(await expand(payload!.handle!)).toBeUndefined();
  expect(
    await api.inspectNodeValue(id, pause.id, pause.id, 0, payload!.handle!),
  ).toBeUndefined();
  expect(
    await api.inspectNodeValue(run.id, run.id, pause.id, 0, payload!.handle!),
  ).toBeUndefined();

  const pending = expand(fresh!);
  const resume = api.moveNodeRun(id, run.id, pause.id, "resume");
  expect(await pending).toBeUndefined();
  expect(await resume).toBe(true);
  const next = await vi.waitFor(() => {
    const next = api.nodeRunState(id)?.pause;
    expect(next).toBeDefined();
    expect(next?.id).not.toBe(pause.id);
    return next!;
  });
  expect(
    await api.inspectNodeValue(id, run.id, next.id, 0, fresh!),
  ).toBeUndefined();

  expect(await api.moveNodeRun(id, run.id, next.id, "resume")).toBe(true);
  await vi.waitFor(() =>
    expect(api.nodeRunState(id)).toMatchObject({
      phase: "finished",
      stdout: "確認済み\n",
      exitCode: 0,
    }),
  );
});

test("巨大な配列や Proxy を展開せず、値の読み取りでコードを実行しない", async (context) => {
  const { api, id, run, initial } = await startDebug(
    context,
    [
      "const calls = [];",
      "Error.prepareStackTrace = () => { calls.push('stack'); return 'stack'; };",
      "const error = new Error('例外');",
      "Object.defineProperty(error, 'name', { get() { calls.push('name'); } });",
      "const payload = Object.create({ inherited: 9 });",
      "Object.assign(payload, {",
      "  error,",
      "  proxy: new Proxy({}, { ownKeys() { calls.push('proxy'); return []; } }),",
      "  hugeTypedArray: new Uint8Array(125000),",
      "  hugeArray: new Array(1048576),",
      "  sample: new Uint16Array([23]),",
      "  shared: new Uint8Array(new SharedArrayBuffer(1, { maxByteLength: 125000 })),",
      "  longText: 'a'.repeat(1048576),",
      "});",
      "payload.self = payload;",
      "Object.defineProperty(payload, 'accessor', { get() { calls.push('getter'); } });",
      "Reflect.ownKeys = () => { calls.push('patched ownKeys'); return []; };",
      "Object.getOwnPropertyDescriptor = () => { calls.push('patched descriptor'); };",
      "queueMicrotask(() => calls.push('microtask'));",
      "debugger;",
      "console.log(calls.length);",
    ].join("\n"),
  );
  const pause = await vi.waitFor(() => {
    const pause = api.nodeRunState(id)?.pause;
    expect(pause?.id).not.toBe(initial.id);
    expect(pause?.frames[0]?.location?.line).toBe(20);
    return pause!;
  });

  const variables = await api.inspectNodeFrame(id, run.id, pause.id, 0);
  const root = variables?.find(({ name }) => name === "payload");
  expect(root?.handle).toEqual(expect.any(String));
  const expand = (handle: string) =>
    api.inspectNodeValue(id, run.id, pause.id, 0, handle);
  const children = (await expand(root!.handle!))?.properties;
  expect(children?.map(({ name }) => name)).not.toContain("inherited");
  expect(children).toEqual(
    expect.arrayContaining([
      { name: "self", value: "Object", handle: root!.handle },
      { name: "accessor", value: "—", unavailable: "accessor" },
      { name: "proxy", value: "Proxy", unavailable: "proxy" },
      {
        name: "hugeTypedArray",
        value: "Uint8Array(125000)",
        unavailable: "indexedLimit",
      },
      {
        name: "hugeArray",
        value: "Array(1048576)",
        unavailable: "indexedLimit",
      },
      expect.objectContaining({ name: "sample", value: "Uint16Array(1)" }),
      { name: "shared", value: "Uint8Array(1)", unavailable: "growableBuffer" },
    ]),
  );
  const sample = children?.find(({ name }) => name === "sample");
  expect(await expand(sample!.handle!)).toEqual({
    properties: [{ name: "0", value: "23" }],
    truncated: false,
  });
  const error = children?.find(({ name }) => name === "error");
  expect((await expand(error!.handle!))?.properties).toEqual(
    expect.arrayContaining([
      { name: "name", value: "—", unavailable: "accessor" },
      { name: "stack", value: "—", unavailable: "lazyStack" },
      { name: "message", value: '"例外"' },
    ]),
  );
  const longText = children?.find(({ name }) => name === "longText");
  expect(longText?.value).toHaveLength(280);
  expect(await api.moveNodeRun(id, run.id, pause.id, "resume")).toBe(true);
  await vi.waitFor(() =>
    expect(api.nodeRunState(id)).toMatchObject({
      phase: "finished",
      stdout: "0\n",
      exitCode: 0,
    }),
  );
}, 10000);

test("未初期化の変数とスタック整形用の値を飛ばして残りの変数を読める", async (context) => {
  const { api, id, run } = await startDebug(
    context,
    [
      "function inspect() {",
      "  const calls = [];",
      "  Error.prepareStackTrace = () => { calls.push('stack'); return 'stack'; };",
      "  const captured = { ready: 37 };",
      "  Error.captureStackTrace(captured);",
      "  const stack = 45;",
      "  const many = [10];",
      "  for (let index = 0; index < 50000; index++) many['property' + index] = index;",
      "  debugger;",
      "  const pending = 5;",
      "  console.log(captured.ready, pending, stack, many.length, calls.length);",
      "}",
      "inspect();",
    ].join("\n"),
  );
  const pause = await vi.waitFor(() => {
    const pause = api.nodeRunState(id)?.pause;
    expect(pause?.frames[0]?.functionName).toBe("inspect");
    return pause!;
  });

  const variables = await api.inspectNodeFrame(id, run.id, pause.id, 0);
  const captured = variables?.find(({ name }) => name === "captured");
  expect(captured?.handle).toEqual(expect.any(String));
  expect(variables?.find(({ name }) => name === "pending")).toMatchObject({
    value: "—",
    unavailable: "unreadable",
  });
  expect(variables?.find(({ name }) => name === "stack")).toMatchObject({
    value: "45",
  });
  const many = variables?.find(({ name }) => name === "many");
  expect(many).toMatchObject({ value: "Array(1)", handle: expect.any(String) });
  const bounded = await api.inspectNodeValue(
    id,
    run.id,
    pause.id,
    0,
    many!.handle!,
  );
  expect(bounded?.truncated).toBe(true);
  expect(bounded?.properties).toHaveLength(60);
  expect(bounded?.properties[0]).toEqual({ name: "0", value: "10" });
  expect(bounded?.properties[59]).toEqual({ name: "property57", value: "57" });
  expect(
    await api.inspectNodeValue(id, run.id, pause.id, 0, captured!.handle!),
  ).toEqual({
    properties: [
      { name: "ready", value: "37" },
      { name: "stack", value: "—", unavailable: "lazyStack" },
    ],
    truncated: false,
  });
  expect(await api.moveNodeRun(id, run.id, pause.id, "resume")).toBe(true);
  await vi.waitFor(() =>
    expect(api.nodeRunState(id)).toMatchObject({
      phase: "finished",
      stdout: "37 5 45 1 0\n",
      exitCode: 0,
    }),
  );
});

test("プロトタイプの getter があっても配列と String を展開できる", async (context) => {
  const { api, id, run } = await startDebug(
    context,
    [
      "let calls = 0;",
      "function examine(payload) { debugger; return payload; }",
      "for (const name of ['growable', 'reference', 'unavailable', 'value']) {",
      "  Object.defineProperty(Object.prototype, name, { configurable: true, get() { calls++; return true; } });",
      "}",
      "examine({ array: [21], boxed: new String('a'), typed: new Uint8Array([22]) });",
      "for (const name of ['growable', 'reference', 'unavailable', 'value']) delete Object.prototype[name];",
      "console.log(calls);",
    ].join("\n"),
  );
  const pause = await vi.waitFor(() => {
    const pause = api.nodeRunState(id)?.pause;
    expect(pause?.frames[0]?.functionName).toBe("examine");
    return pause!;
  });

  const variables = await api.inspectNodeFrame(id, run.id, pause.id, 0);
  const handle = variables?.find(({ name }) => name === "payload")?.handle;
  expect(handle).toEqual(expect.any(String));
  const expand = (handle: string) =>
    api.inspectNodeValue(id, run.id, pause.id, 0, handle);
  const payload = await expand(handle!);
  const [array, boxed, typed] = payload?.properties ?? [];
  expect(array).toEqual({
    name: "array",
    value: "Array(1)",
    handle: expect.any(String),
  });
  expect(boxed).toEqual({
    name: "boxed",
    value: "String(1)",
    handle: expect.any(String),
  });
  expect(typed).toEqual({
    name: "typed",
    value: "Uint8Array(1)",
    handle: expect.any(String),
  });
  expect((await expand(typed!.handle!))?.properties[0]).toEqual({
    name: "0",
    value: "22",
  });
  expect((await expand(array!.handle!))?.properties[0]).toEqual({
    name: "0",
    value: "21",
  });
  expect((await expand(boxed!.handle!))?.properties[0]).toEqual({
    name: "0",
    value: '"a"',
  });

  expect(await api.moveNodeRun(id, run.id, pause.id, "resume")).toBe(true);
  await vi.waitFor(() =>
    expect(api.nodeRunState(id)).toMatchObject({
      phase: "finished",
      stdout: "0\n",
      exitCode: 0,
    }),
  );
});

test("組み込み値の要約は差し替えた getter やメソッドを使わずに表示する", async (context) => {
  vi.stubEnv("TZ", "UTC");
  const { api, id, run } = await startDebug(
    context,
    [
      "const calls = [];",
      "const map = new Map([[1, 2]]);",
      "const set = new Set([1, 2]);",
      "const date = new Date('2023-11-14T00:00:00.000Z');",
      "const pattern = /example/g;",
      "const bytes = Buffer.from([1, 2]);",
      "const otherBytes = new Uint8Array([3]);",
      "Object.setPrototypeOf(otherBytes, new Proxy({}, { getPrototypeOf() { calls.push('prototype'); return null; } }));",
      "const unexpected = () => { calls.push('unexpected'); return undefined; };",
      "const raw = new ArrayBuffer(207);",
      "const shared = new SharedArrayBuffer(10);",
      "const view = new DataView(raw);",
      "const detached = new ArrayBuffer(8);",
      "const detachedView = new DataView(detached);",
      "structuredClone(detached, { transfer: [detached] });",
      "const promise = Promise.resolve(5);",
      "const weakMap = new WeakMap();",
      "const weakSet = new WeakSet();",
      "const number = new Number(95);",
      "const bool = new Boolean(false);",
      "const integer = Object(10n);",
      "const symbol = Object(Symbol('tag'));",
      "const weakRef = new WeakRef({});",
      "const error = new TypeError('example');",
      "class Sample {}",
      "const sample = new Sample();",
      "const other = Object.create({ get constructor() { return unexpected(); } });",
      "const named = Object.create({ constructor: new Proxy(function Untrusted() {}, { getOwnPropertyDescriptor: unexpected }) });",
      "const nameGetter = function () {};",
      "Object.defineProperty(nameGetter, 'name', { get: unexpected });",
      "const unsafeName = Object.create({ constructor: nameGetter });",
      "const proxyPrototype = Object.create(new Proxy({}, { getOwnPropertyDescriptor: unexpected }));",
      "for (const value of [raw, shared, view, detachedView]) Object.defineProperty(value, 'byteLength', { get: unexpected });",
      "for (const value of [number, bool, integer, symbol]) Object.defineProperty(value, 'valueOf', { get: unexpected });",
      "Object.defineProperty(promise, 'then', { get: unexpected });",
      "Object.defineProperty(sample, Symbol.toStringTag, { get: unexpected });",
      "for (const value of [map, set]) Object.defineProperty(value, 'size', { get: unexpected });",
      "for (const key of ['source', 'global', 'flags']) Object.defineProperty(pattern, key, { get: unexpected });",
      "Date.prototype.toString = unexpected;",
      "Object.defineProperty(Buffer, Symbol.hasInstance, { value: unexpected });",
      "function examine(payload) { debugger; return payload; }",
      "examine({ map, set, date, pattern, bytes, otherBytes, raw, shared, view, detachedView, promise, weakMap, weakSet, number, bool, integer, symbol, weakRef, error, sample, other, named, unsafeName, proxyPrototype });",
      "console.log(calls.length);",
    ].join("\n"),
  );
  const pause = await vi.waitFor(() => {
    const pause = api.nodeRunState(id)?.pause;
    expect(pause?.frames[0]?.functionName).toBe("examine");
    return pause!;
  });

  const variables = await api.inspectNodeFrame(id, run.id, pause.id, 0);
  const handle = variables?.find(({ name }) => name === "payload")?.handle;
  expect(handle).toEqual(expect.any(String));
  const payload = await api.inspectNodeValue(id, run.id, pause.id, 0, handle!);
  expect(payload?.properties.map(({ name, value }) => [name, value])).toEqual([
    ["map", "Map(1)"],
    ["set", "Set(2)"],
    ["date", new Date("2023-11-14T00:00:00.000Z").toString()],
    ["pattern", "/example/g"],
    ["bytes", "Buffer(2)"],
    ["otherBytes", "Uint8Array(1)"],
    ["raw", "ArrayBuffer(207)"],
    ["shared", "SharedArrayBuffer(10)"],
    ["view", "DataView(207)"],
    ["detachedView", "DataView(0)"],
    ["promise", "Promise"],
    ["weakMap", "WeakMap"],
    ["weakSet", "WeakSet"],
    ["number", "Number"],
    ["bool", "Boolean"],
    ["integer", "BigInt"],
    ["symbol", "Symbol"],
    ["weakRef", "WeakRef"],
    ["error", "TypeError"],
    ["sample", "Sample"],
    ["other", "Object"],
    ["named", "Object"],
    ["unsafeName", "Object"],
    ["proxyPrototype", "Object"],
  ]);
  expect(await api.moveNodeRun(id, run.id, pause.id, "resume")).toBe(true);
  await vi.waitFor(() =>
    expect(api.nodeRunState(id)).toMatchObject({
      phase: "finished",
      stdout: "0\n",
      exitCode: 0,
    }),
  );
});

test("停止中の特殊な数値を識別し、先頭60件まで展開して続きがあることを返す", async (context) => {
  const { api, id, run } = await startDebug(
    context,
    [
      "function inspect(values) { debugger; return values; }",
      "const large = Object.fromEntries(Array.from({ length: 61 }, (_, i) => ['item' + i, i]));",
      "inspect({ negativeZero: -0, infinite: Infinity, unknown: NaN, missing: undefined, nothing: null,",
      "  small: -12n, huge: 10n ** 1000n, negativeHuge: -(10n ** 1000n),",
      "  label: Symbol('value'), empty: Object.create(null), fn() {}, large });",
      "console.log('finished');",
    ].join("\n"),
  );
  const pause = await vi.waitFor(() => {
    const current = api.nodeRunState(id)?.pause;
    expect(current?.frames[0]?.functionName).toBe("inspect");
    return current!;
  });
  const vars = await api.inspectNodeFrame(id, run.id, pause.id, 0);
  const values = vars?.find(({ name }) => name === "values")?.handle;
  expect(values).toEqual(expect.any(String));
  const expand = (handle: string) =>
    api.inspectNodeValue(id, run.id, pause.id, 0, handle);
  const properties = await expand(values!);
  expect(
    properties?.properties.map(({ name, value }) => [name, value]),
  ).toEqual([
    ["negativeZero", "-0"],
    ["infinite", "Infinity"],
    ["unknown", "NaN"],
    ["missing", "undefined"],
    ["nothing", "null"],
    ["small", "-12n"],
    ["huge", "BigInt(…)"],
    ["negativeHuge", "BigInt(…)"],
    ["label", "Symbol(value)"],
    ["empty", "Object"],
    ["fn", "Function"],
    ["large", "Object"],
  ]);
  const empty = properties?.properties.find(({ name }) => name === "empty");
  const large = properties?.properties.find(({ name }) => name === "large");
  expect(empty?.handle).toEqual(expect.any(String));
  expect(large?.handle).toEqual(expect.any(String));
  expect(await expand(empty!.handle!)).toEqual({
    properties: [],
    truncated: false,
  });
  expect(await expand(large!.handle!)).toEqual({
    properties: Array.from({ length: 60 }, (_, index) => ({
      name: `item${index}`,
      value: String(index),
    })),
    truncated: true,
  });

  expect(await api.moveNodeRun(id, run.id, pause.id, "resume")).toBe(true);
  expect(await nextDebugPauseOrExit(api, id, pause.id)).toMatchObject({
    phase: "finished",
    stdout: "finished\n",
    exitCode: 0,
  });
});

test("多数の変数を展開して参照上限に達しても既に開ける値を確認して再開できる", async (context) => {
  const source = [
    "function makeGroups(count) {",
    "  return Array.from({ length: count }, () => Array.from({ length: 60 }, () => ({ total: 7 })));",
    "}",
    "function inspect(first, second) {",
    "  debugger;",
    "  console.log(first.length + second.length);",
    "}",
    "inspect(makeGroups(60), makeGroups(10));",
  ].join("\n");
  const { api, id, run, initial } = await startDebug(context, source);
  const state = await nextDebugPauseOrExit(api, id, initial.id);
  const pause = state.pause;
  expect(pause?.frames[0]?.functionName).toBe("inspect");
  if (!pause) throw Error("変数を展開する場所で停止しませんでした。");
  const variables = await api.inspectNodeFrame(id, run.id, pause.id, 0);

  const expand = async (handle: string) => {
    const result = await api.inspectNodeValue(id, run.id, pause.id, 0, handle);
    if (!result) throw Error("変数の展開結果がありません。");
    return result;
  };
  async function expandGroups(name: string, count: number) {
    const parent = variables?.find(
      (variable) => variable.name === name,
    )?.handle;
    if (!parent) throw Error(`${name} の参照がありません。`);
    const { properties } = await expand(parent);
    const groups = properties.filter((property) => property.name !== "length");
    expect(groups).toHaveLength(count);
    return (
      await Promise.all(
        groups.map(({ handle }) => {
          if (!handle) throw Error("要素の配列を開けません。");
          return expand(handle);
        }),
      )
    ).flatMap((group) => group.properties);
  }

  const first = await expandGroups("first", 60);
  expect(first).toHaveLength(3600);
  expect(
    first.every(
      ({ handle, unavailable }) => !!handle && unavailable === undefined,
    ),
  ).toBe(true);
  const second = await expandGroups("second", 10);
  expect(second).toHaveLength(600);
  const beyondLimit = second.filter(
    ({ unavailable }) => unavailable === "referenceLimit",
  );
  expect(beyondLimit.length).toBeGreaterThan(0);
  expect(beyondLimit.length).toBeLessThan(second.length);
  expect(
    beyondLimit.every(
      ({ handle, value }) => handle === undefined && value === "Object",
    ),
  ).toBe(true);
  expect(await expand(first[0]!.handle!)).toEqual({
    properties: [{ name: "total", value: "7" }],
    truncated: false,
  });
  expect(await api.moveNodeRun(id, run.id, pause.id, "resume")).toBe(true);
  expect(await nextDebugPauseOrExit(api, id, pause.id)).toMatchObject({
    phase: "finished",
    stdout: "70\n",
    exitCode: 0,
  });
}, 10000);

test("別の実行コンテキストで停止しても、呼び出し元の変数を読んで再開できる", async (context) => {
  const { api, id, run } = await startDebug(
    context,
    [
      "import vm from 'node:vm';",
      "function caller() {",
      "  const callerValue = 17;",
      "  vm.runInNewContext('const vmValue = 21; debugger;', {});",
      "  console.log(callerValue);",
      "}",
      "caller();",
    ].join("\n"),
  );
  const pause = await vi.waitFor(() => {
    const pause = api.nodeRunState(id)?.pause;
    expect(pause?.frames[0]?.label).toBe("evalmachine.<anonymous>");
    return pause!;
  });
  expect(pause.frames[0]?.valuesUnavailable).toBe("otherContext");
  expect(await api.inspectNodeFrame(id, run.id, pause.id, 0)).toBeUndefined();
  const caller = pause.frames.findIndex(
    ({ functionName }) => functionName === "caller",
  );
  expect(caller).toBeGreaterThan(0);
  expect(await api.inspectNodeFrame(id, run.id, pause.id, caller)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: "callerValue", value: "17" }),
    ]),
  );
  expect(await api.moveNodeRun(id, run.id, pause.id, "resume")).toBe(true);
  await vi.waitFor(() =>
    expect(api.nodeRunState(id)).toMatchObject({
      phase: "finished",
      stdout: "17\n",
      exitCode: 0,
    }),
  );
});

test("変数を読み取れない Node.js でも、呼び出し元を確認してデバッグを続けられる", async (context) => {
  const request = InspectorConnection.prototype.request;
  const requests = vi.spyOn(InspectorConnection.prototype, "request");
  requests.mockImplementation(async function (
    this: InspectorConnection,
    method,
    params,
  ) {
    if (method === "Runtime.evaluate") {
      await request.call(this, "Runtime.evaluate", {
        expression: "delete process.getBuiltinModule",
      });
    }
    return request.call(this, method, params);
  });
  try {
    const { api, id, run, initial } = await startDebug(
      context,
      [
        "function calculate(input) {",
        "  debugger;",
        "  return input * 3;",
        "}",
        "console.log(calculate(7));",
      ].join("\n"),
    );

    const paused = await nextDebugPauseOrExit(api, id, initial.id);
    if (!paused.pause) throw Error("関数の中で停止しませんでした。");
    expect(paused.pause.frames[0]).toMatchObject({
      functionName: "calculate",
      valuesUnavailable: "readerUnavailable",
      location: { path: filename, line: 2 },
    });
    expect(paused.pause.frames[1]?.location).toMatchObject({
      path: filename,
      line: 5,
    });
    expect(
      await api.inspectNodeFrame(id, run.id, paused.pause.id, 0),
    ).toBeUndefined();
    expect(await api.moveNodeRun(id, run.id, paused.pause.id, "stepOver")).toBe(
      true,
    );
    const next = await nextDebugPauseOrExit(api, id, paused.pause.id);
    if (!next.pause) throw Error("次の行で停止しませんでした。");
    expect(next.pause.frames[0]).toMatchObject({
      functionName: "calculate",
      location: { path: filename, line: 3 },
    });
    expect(await api.moveNodeRun(id, run.id, next.pause.id, "resume")).toBe(
      true,
    );
    expect(await nextDebugPauseOrExit(api, id, next.pause.id)).toMatchObject({
      phase: "finished",
      stdout: "21\n",
      exitCode: 0,
    });
  } finally {
    requests.mockRestore();
  }
}, 10000);

test("版変更で実行を拒否し、古い停止要求と承認を次の実行に使わない", async (context) => {
  const source = "console.log('ready'); setInterval(() => {}, 1000);\n";
  const { api, id, cwd, version } = await setup(context, source);
  const opts = { version, mode: "run", args: [], breakpoints: [] } as const;
  const prepare = async () => {
    const preview = await api.prepareNodeRun(id, filename, {
      ...opts,
      args: [],
      breakpoints: [],
    });
    if (preview.kind !== "ready") throw Error(preview.kind);
    return preview;
  };

  const first = await prepare();
  await writeFile(join(cwd, filename), "throw Error('changed file ran');\n");
  const stale = api.startNodeRun(id, first.token);
  if (stale.kind !== "started") throw Error(stale.kind);
  await vi.waitFor(() =>
    expect(api.nodeRunState(id)).toMatchObject({
      phase: "finished",
      stdout: "",
      stderr: "",
      error: "changed",
    }),
  );
  await writeFile(join(cwd, filename), source);
  const second = await prepare();
  const current = api.startNodeRun(id, second.token);
  if (current.kind !== "started") throw Error(current.kind);
  expect(api.isRunningProgram(id, stale.id)).toBe(false);
  expect(api.isRunningProgram(id, current.id)).toBe(true);
  api.stopNodeRun(id, stale.id);
  expect(api.startNodeRun(id, first.token)).toEqual({ kind: "changed" });
  await vi.waitFor(() =>
    expect(api.nodeRunState(id)).toMatchObject({
      id: current.id,
      phase: "running",
      stdout: "ready\n",
    }),
  );
  api.stopNodeRun(id, current.id);
  await vi.waitFor(() =>
    expect(api.nodeRunState(id)).toMatchObject({
      id: current.id,
      phase: "finished",
      stopped: true,
    }),
  );
  expect(api.isRunningProgram(id, current.id)).toBe(false);
  expect(api.runningPrograms()).toEqual([]);
});

test("Node.js の起動名と引数を保ち、親から preload 環境変数を引き継がない", async (context) => {
  const { api, id, cwd, version, temporary } = await setup(
    context,
    "console.log(JSON.stringify([process.env.NODE_OPTIONS, process.env.NODE_PATH, process.env.LD_PRELOAD]));\n",
  );
  const bin = join(temporary, "bin");
  await mkdir(bin);
  const shim = join(bin, "runtime-shim");
  const node = shellArgument(process.execPath);
  await writeFile(
    shim,
    `#!/bin/sh
[ "\${0##*/}" = node ] || exit 22
exec ${node} "$@"
`,
    { mode: 0o700 },
  );
  await symlink(shim, join(bin, "node"));
  const preload = join(cwd, "preload.cjs");
  await writeFile(preload, "throw Error('unapproved preload ran');");
  vi.stubEnv("PATH", bin + delimiter + process.env.PATH);
  vi.stubEnv("NODE_OPTIONS", "--require=" + preload);
  vi.stubEnv("NODE_PATH", cwd);
  vi.stubEnv("LD_PRELOAD", "grove-test-unapproved.so");
  const preview = await api.prepareNodeRun(id, filename, {
    version,
    mode: "run",
    args: [],
    breakpoints: [],
  });
  expect(preview).toMatchObject({
    kind: "ready",
    executable: join(bin, "node"),
  });
  if (preview.kind !== "ready") throw Error(preview.kind);
  api.startNodeRun(id, preview.token);
  await vi.waitFor(() =>
    expect(api.nodeRunState(id)).toMatchObject({
      phase: "finished",
      stdout: "[null,null,null]\n",
      stderr: "",
      exitCode: 0,
    }),
  );
});

test("PATH から Node.js が見つからないときは起動せず、利用可能になった後に確認できる", async (context) => {
  const { api, id, version, temporary } = await setup(
    context,
    'console.log("recovered");',
  );
  const bin = join(temporary, "bin");
  await mkdir(bin);
  const git = execFileSync("/bin/sh", ["-c", "command -v git"], {
    encoding: "utf8",
  }).trim();
  await symlink(git, join(bin, "git"));
  await mkdir(join(bin, "node"));
  vi.stubEnv("PATH", bin);
  const options = { version, mode: "run" as const, args: [], breakpoints: [] };

  expect(await api.prepareNodeRun(id, filename, options)).toEqual({
    kind: "unavailable",
  });
  expect(api.nodeRunState(id)).toBeUndefined();

  await rm(join(bin, "node"), { recursive: true });
  await symlink(process.execPath, join(bin, "node"));
  const preview = await api.prepareNodeRun(id, filename, options);
  if (preview.kind !== "ready") throw Error(preview.kind);
  expect(preview.executable).toBe(join(bin, "node"));
  expect(api.startNodeRun(id, preview.token).kind).toBe("started");
  expect(await nextDebugPauseOrExit(api, id)).toMatchObject({
    phase: "finished",
    stdout: "recovered\n",
    exitCode: 0,
  });
});

test("確認できた実行ファイルでも OS がプログラムを起動できない場合は失敗として終了する", async (context) => {
  const { api, id, version, temporary } = await setup(
    context,
    'console.log("must not run");',
  );
  const bin = join(temporary, "bin");
  await mkdir(bin);
  await writeFile(
    join(bin, "node"),
    `#!${join(bin, "missing-interpreter")}\n`,
    {
      mode: 0o700,
    },
  );
  vi.stubEnv("PATH", bin + delimiter + process.env.PATH);
  const preview = await api.prepareNodeRun(id, filename, {
    version,
    mode: "run",
    args: [],
    breakpoints: [],
  });
  if (preview.kind !== "ready") throw Error(preview.kind);
  expect(preview.executable).toBe(join(bin, "node"));
  const run = api.startNodeRun(id, preview.token);
  if (run.kind !== "started") throw Error(run.kind);

  expect(await nextDebugPauseOrExit(api, id)).toMatchObject({
    id: run.id,
    phase: "finished",
    error: "failed",
    stdout: "",
    stderr: "",
  });
});

test("Inspector のアドレスの代わりに起動エラーが返る場合は、標準エラーを残して終了する", async (context) => {
  const { api, id, version, temporary } = await setup(
    context,
    'console.log("must not run");',
  );
  const bin = join(temporary, "bin");
  await mkdir(bin);
  await writeFile(
    join(bin, "node"),
    '#!/bin/sh\nprintf "Inspector is unavailable in this runtime\\n" >&2\nexit 21\n',
    { mode: 0o700 },
  );
  vi.stubEnv("PATH", bin + delimiter + process.env.PATH);
  const preview = await api.prepareNodeRun(id, filename, {
    version,
    mode: "debug",
    args: [],
    breakpoints: [],
  });
  if (preview.kind !== "ready") throw Error(preview.kind);
  expect(preview.executable).toBe(join(bin, "node"));
  const run = api.startNodeRun(id, preview.token);
  if (run.kind !== "started") throw Error(run.kind);

  const state = await nextDebugPauseOrExit(api, id);
  expect(state).toMatchObject({
    id: run.id,
    phase: "finished",
    error: "inspector",
    stdout: "",
    stderr: "Inspector is unavailable in this runtime\n",
  });
  expect(state.pause).toBeUndefined();
});

test("起動確認後に PATH 上の実行ファイルが置き換わったら、新旧どちらの実行ファイルも起動しない", async (context) => {
  const { api, id, cwd, version, temporary } = await setup(
    context,
    'console.log("confirmed source");',
  );
  const bin = join(temporary, "bin");
  await mkdir(bin);
  const executable = join(bin, "node");
  await symlink(process.execPath, executable);
  vi.stubEnv("PATH", bin + delimiter + process.env.PATH);
  const preview = await api.prepareNodeRun(id, filename, {
    version,
    mode: "run",
    args: [],
    breakpoints: [],
  });
  if (preview.kind !== "ready") throw Error(preview.kind);
  expect(preview.executable).toBe(executable);

  await rm(executable);
  await writeFile(executable, '#!/bin/sh\nprintf "ran" > unexpected-run\n', {
    mode: 0o700,
  });
  const run = api.startNodeRun(id, preview.token);
  if (run.kind !== "started") throw Error(run.kind);
  expect(await nextDebugPauseOrExit(api, id)).toMatchObject({
    id: run.id,
    phase: "finished",
    error: "changed",
    stdout: "",
    stderr: "",
  });
  await expect(access(join(cwd, "unexpected-run"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("Node.js が確認と異なるソースを読み込んだ場合は、最初の命令を実行する前に停止する", async (context) => {
  const { api, id, cwd, version, temporary } = await setup(
    context,
    'console.log("confirmed source");',
  );
  const bin = join(temporary, "bin");
  await mkdir(bin);
  const node = shellArgument(process.execPath);
  const changedSource =
    'import { writeFileSync } from "node:fs"; writeFileSync("started", "unexpected");';
  await writeFile(
    join(bin, "node"),
    `#!/bin/sh
printf '%s\\n' '${changedSource}' > '${filename}'
exec ${node} "$@"
`,
    { mode: 0o700 },
  );
  vi.stubEnv("PATH", bin + delimiter + process.env.PATH);
  const preview = await api.prepareNodeRun(id, filename, {
    version,
    mode: "debug",
    args: [],
    breakpoints: [1],
  });
  if (preview.kind !== "ready") throw Error(preview.kind);
  const run = api.startNodeRun(id, preview.token);
  if (run.kind !== "started") throw Error(run.kind);
  expect(await nextDebugPauseOrExit(api, id)).toMatchObject({
    id: run.id,
    phase: "finished",
    error: "sourceChanged",
    exitSignal: "SIGKILL",
    stdout: "",
  });
  expect(await readFile(join(cwd, filename), "utf8")).toBe(
    changedSource + "\n",
  );
  await expect(access(join(cwd, "started"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test.for([
  ["サンプルを送らなかった", ""],
  ["不完全な JSON を返した", "printf '{' >&3"],
  [
    "サンプル集計が一致しない",
    `printf '%s' '{"totalSamples":2,"frames":[{"functionName":"work","label":"example.mjs","line":1,"samples":3}]}' >&3`,
  ],
])(
  "CPU 計測で Node.js が%s場合も実行結果を保持する",
  async ([description, response], context) => {
    const { api, id, version, temporary } = await setup(
      context,
      'console.log("confirmed source");',
    );
    const executable = await installNodeLauncher(
      temporary,
      `printf 'runtime done\\n'
${response}
exit 17`,
    );
    const preview = await api.prepareNodeRun(id, filename, {
      version,
      mode: "cpu",
      args: [],
      breakpoints: [],
    });
    if (preview.kind !== "ready") throw Error(preview.kind);
    expect(preview.executable).toBe(executable);
    expect(api.startNodeRun(id, preview.token).kind).toBe("started");
    expect(await nextDebugPauseOrExit(api, id), description).toMatchObject({
      phase: "finished",
      exitCode: 17,
      stdout: "runtime done\n",
      stderr: "",
      cpuProfile: { kind: "unavailable" },
    });
  },
);

test("Inspector ポートが起動子と別の PID に属する場合は照合を拒否する", async () => {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
  });
  const done = once(child, "close");
  try {
    await once(child, "spawn");
    const address = server.address();
    if (!child.pid || !address || typeof address === "string")
      throw Error("ポートの情報を取得できません");
    expect(await ownsLocalInspector(process.pid, address.port)).toBe(true);
    expect(await ownsLocalInspector(child.pid, address.port)).toBe(false);
  } finally {
    child.kill("SIGKILL");
    await done;
    server.close();
  }
});

test.for(["stop", "exit"] as const)(
  "子プロセスを同じグループに持つとき、%s で終了後に追記させない",
  { timeout: 12_000 },
  async (mode, context) => {
    const worker =
      "import { existsSync, writeFileSync } from 'node:fs'; writeFileSync('worker-ready','yes'); " +
      "setInterval(() => { if (existsSync('release')) writeFileSync('after-stop','yes'); }, 25);";
    const source =
      "import { spawn } from 'node:child_process'; import { existsSync } from 'node:fs';\n" +
      `const child = spawn(process.execPath, ['--input-type=module','-e',${JSON.stringify(worker)}], {stdio:'ignore'});\n` +
      "child.unref();\n" +
      "const wait = setInterval(() => { if (existsSync('worker-ready')) { console.log('ready');" +
      (mode === "exit" ? " clearInterval(wait);" : "") +
      " } }, 25);\n";
    const { api, id, cwd, version } = await setup(context, source);
    const preview = await api.prepareNodeRun(id, filename, {
      version,
      mode: "run",
      args: [],
      breakpoints: [],
    });
    if (preview.kind !== "ready") throw Error(preview.kind);
    const run = api.startNodeRun(id, preview.token);
    if (run.kind !== "started") throw Error(run.kind);
    await vi.waitFor(async () =>
      expect(await readFile(join(cwd, "worker-ready"), "utf8")).toBe("yes"),
    );
    await vi.waitFor(() =>
      expect(api.nodeRunState(id)?.stdout).toContain("ready\n"),
    );
    if (mode === "stop") api.stopNodeRun(id, run.id);
    await vi.waitFor(() =>
      expect(api.nodeRunState(id)).toMatchObject({
        id: run.id,
        phase: "finished",
        stdout: expect.stringContaining("ready\n"),
      }),
    );
    await writeFile(join(cwd, "release"), "yes");
    await wait(180);
    await expect(access(join(cwd, "after-stop"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
);

test(
  "独立したグループに移った子は停止せず、引き継がれた出力パイプを閉じて終了を報告する",
  {
    timeout: 12_000,
  },
  async (context) => {
    const worker =
      "import { existsSync, writeFileSync } from 'node:fs'; writeFileSync('worker-ready','yes'); " +
      "const wait = setInterval(() => { if (!existsSync('worker-ready')) process.exit(); " +
      "if (existsSync('release')) { writeFileSync('after-stop','yes'); clearInterval(wait); } }, 25); " +
      "setTimeout(() => process.exit(), 8000).unref();";
    const source =
      "import { spawn } from 'node:child_process'; import { existsSync } from 'node:fs';\n" +
      `const child = spawn(process.execPath, ['--input-type=module','-e',${JSON.stringify(worker)}], {detached:true,stdio:['ignore','inherit','inherit']});\n` +
      "child.unref();\n" +
      "const wait = setInterval(() => { if (existsSync('worker-ready')) { console.log('ready'); clearInterval(wait); } }, 25);";
    const { api, id, cwd, version } = await setup(context, source);
    const preview = await api.prepareNodeRun(id, filename, {
      version,
      mode: "run",
      args: [],
      breakpoints: [],
    });
    if (preview.kind !== "ready") throw Error(preview.kind);
    api.startNodeRun(id, preview.token);
    await vi.waitFor(
      () =>
        expect(api.nodeRunState(id)).toMatchObject({
          phase: "finished",
          stdout: "ready\n",
          exitCode: 0,
        }),
      { timeout: 6000 },
    );
    await writeFile(join(cwd, "release"), "yes");
    await vi.waitFor(async () =>
      expect(await readFile(join(cwd, "after-stop"), "utf8")).toBe("yes"),
    );
  },
);

test("V8 とエディターで行番号が異なる区切りを検出し、起動前にデバッグを拒否する", async (context) => {
  const { api, id, version } = await setup(
    context,
    "console.log(1);\u2028console.log(2);\u2029console.log(3);\n",
  );
  const debug = await api.prepareNodeRun(id, filename, {
    version,
    mode: "debug",
    args: [],
    breakpoints: [2],
  });
  expect(debug).toEqual({ kind: "lineSeparators" });
  expect(api.nodeRunState(id)).toBeUndefined();

  const normal = await api.prepareNodeRun(id, filename, {
    version,
    mode: "run",
    args: [],
    breakpoints: [],
  });
  if (normal.kind !== "ready") throw Error(normal.kind);
  api.startNodeRun(id, normal.token);
  await vi.waitFor(() =>
    expect(api.nodeRunState(id)).toMatchObject({
      phase: "finished",
      stdout: "1\n2\n3\n",
      exitCode: 0,
    }),
  );
});

test(
  "停止中に停止を押してもブレークした先の書き込みを実行させない",
  {
    timeout: 10_000,
  },
  async (context) => {
    const { api, id, cwd, version } = await setup(
      context,
      "import { writeFileSync } from 'node:fs';\nwriteFileSync('ran-after-stop','yes');\n",
    );
    const preview = await api.prepareNodeRun(id, filename, {
      version,
      mode: "debug",
      args: [],
      breakpoints: [2],
    });
    if (preview.kind !== "ready") throw Error(preview.kind);
    const run = api.startNodeRun(id, preview.token);
    if (run.kind !== "started") throw Error(run.kind);
    await vi.waitFor(() => expect(api.nodeRunState(id)?.phase).toBe("paused"), {
      timeout: 5000,
    });
    await expect(access(join(cwd, "ran-after-stop"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    api.stopNodeRun(id, run.id);
    await vi.waitFor(() =>
      expect(api.nodeRunState(id)).toMatchObject({
        phase: "finished",
        stopped: true,
        exitSignal: "SIGKILL",
      }),
    );
    await expect(access(join(cwd, "ran-after-stop"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
);

test("Node.js で環境プロキシが有効でも Inspector をループバックへ直接接続する", async () => {
  let upgrades = 0;
  let proxyRequests = 0;
  const loopback = createServer((socket) => {
    upgrades++;
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  });
  const proxy = createServer((socket) => {
    proxyRequests++;
    socket.destroy();
  });
  try {
    loopback.listen(0, "127.0.0.1");
    proxy.listen(0, "127.0.0.1");
    await Promise.all([once(loopback, "listening"), once(proxy, "listening")]);
    const endpoint = loopback.address();
    const proxyAddress = proxy.address();
    if (
      !endpoint ||
      typeof endpoint === "string" ||
      !proxyAddress ||
      typeof proxyAddress === "string"
    )
      throw Error("ループバックに待ち受けポートを作成できません。");
    const proxyUrl = `http://127.0.0.1:${proxyAddress.port}`;
    const module = new URL(
      "../src/modules/nodeRun/inspectorConnection.ts",
      import.meta.url,
    ).href;
    const program =
      `import { InspectorConnection } from ${JSON.stringify(module)};\n` +
      `const connection = new InspectorConnection("ws://127.0.0.1:${endpoint.port}/test", () => {}, () => {});\n` +
      "try { await connection.opened; } catch {} finally { connection.close(); }";
    await promisify(execFile)(
      process.execPath,
      ["--input-type=module", "-e", program],
      {
        timeout: 4000,
        env: {
          PATH: process.env.PATH,
          NODE_USE_ENV_PROXY: "1",
          HTTP_PROXY: proxyUrl,
          HTTPS_PROXY: proxyUrl,
        },
      },
    );
    expect(upgrades).toBe(1);
    expect(proxyRequests).toBe(0);
  } finally {
    loopback.close();
    proxy.close();
  }
});

test(
  "ESM ローダーが BOM を取り除いたときにエディターの列を二重に補正しない",
  {
    timeout: 10_000,
  },
  async (context) => {
    const { api, id, version } = await setup(
      context,
      "\uFEFF\uFEFFconsole.log(1);\n",
    );
    const preview = await api.prepareNodeRun(id, filename, {
      version,
      mode: "debug",
      args: [],
      breakpoints: [1],
    });
    if (preview.kind !== "ready") throw Error(preview.kind);
    const run = api.startNodeRun(id, preview.token);
    if (run.kind !== "started") throw Error(run.kind);
    const first = await vi.waitFor(
      () => {
        const pause = api.nodeRunState(id)?.pause;
        expect(pause).toBeDefined();
        return pause!;
      },
      { timeout: 5000 },
    );
    expect(await api.moveNodeRun(id, run.id, first.id, "resume")).toBe(true);
    await vi.waitFor(
      () => {
        const pause = api.nodeRunState(id)?.pause;
        expect(pause).toBeDefined();
        expect(pause?.id).not.toBe(first.id);
        expect(pause?.frames[0]?.location).toMatchObject({
          line: 1,
          column: 2,
          version,
        });
      },
      { timeout: 5000 },
    );
    api.stopNodeRun(id, run.id);
  },
);
