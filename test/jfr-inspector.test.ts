import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  access,
  link,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test, vi, type TestContext } from "vitest";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import { deferred } from "./deferred.ts";
import type { JfrResult } from "../src/modules/jfr/profile.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { recordJavaExecution } from "./fixtures/jfrRecording.ts";

async function fixture(
  context: TestContext,
  chooseRecording?: () => Promise<string | undefined>,
) {
  const root = await mkdtemp(join(tmpdir(), "grove-jfr-test-"));
  const repo = join(root, "repo");
  await mkdir(repo);
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  const service = new Service(
    join(root, "profile.sqlite"),
    () => {},
    chooseRecording,
  );
  context.onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git(...testGitIdentity, "commit", "--allow-empty", "-qm", "Initial");
  const session = await service.api.create(repo, "JFR の実行サンプル");
  const request = (key: string, ...args: unknown[]) =>
    dispatchDesktopRequest(
      {
        ...service.api,
        choose: async () => undefined,
        flushDraftStorage: () => {},
        reloadRenderer: async () => {},
        setDialogLanguage: () => {},
        pluginCatalog: async () => "",
        terminal: async () => {},
        input: () => {},
        terminalDrained: () => {},
      },
      key,
      args,
    );
  return { root, repo, session, service, request };
}

const realJfrAvailable =
  spawnSync("jfr", ["version"], { timeout: 3_000 }).status === 0;

test.skipIf(!realJfrAvailable || process.platform === "win32")(
  "作業ツリーの実 JFR を IPC から開き、サンプルの母数を JDK 標準ツールと照合する",
  async (context) => {
    const { root, session, request } = await fixture(context);
    const name = "実行記録.jfr";
    const file = join(session.cwd, name);
    recordJavaExecution(root, file);
    const original = await readFile(file);
    const output = execFileSync(
      "jfr",
      ["print", "--events", "jdk.ExecutionSample", "--stack-depth", "64", file],
      { timeout: 15_000, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" },
    );
    const events = output.split(/^jdk\.ExecutionSample \{/m).slice(1);
    const recursiveSamples = events.filter((event) =>
      event.includes("GrooveProfileFixture.loop("),
    ).length;
    expect(recursiveSamples).toBeGreaterThan(10);
    const result: JfrResult = await request(
      "analyzeJfr",
      session.id,
      name,
      randomUUID(),
    );
    expect(result.kind).toBe("analyzed");
    if (result.kind !== "analyzed") return;
    const { profile } = result;
    expect(profile.samples).toBe(events.length);
    expect(profile.methods).toContainEqual(
      expect.objectContaining({
        name: "GrooveProfileFixture.loop",
        descriptor: "(I)V",
        inclusive: recursiveSamples,
      }),
    );
    for (const threadName of [
      "synthetic-private-thread-a",
      "synthetic-private-thread-b",
    ]) {
      const observed = events.filter((event) =>
        event.includes(`sampledThread = "${threadName}"`),
      ).length;
      expect(observed).toBeGreaterThan(0);
      expect(profile.threads.some(({ samples }) => samples === observed)).toBe(
        true,
      );
    }
    expect(profile.paths).toContainEqual(
      expect.objectContaining({
        frames: expect.arrayContaining([
          expect.objectContaining({ name: "GrooveProfileFixture.busyMain" }),
        ]),
      }),
    );
    expect(JSON.stringify(profile)).not.toContain("synthetic-private");
    expect(await readFile(file)).toEqual(original);

    const damaged = "途切れた記録.jfr";
    await writeFile(join(session.cwd, damaged), original.subarray(0, 57));
    expect(
      await request("analyzeJfr", session.id, damaged, randomUUID()),
    ).toEqual({
      kind: "invalid",
    });
  },
  60_000,
);

test.skipIf(!realJfrAvailable || process.platform === "win32")(
  "標準イベントと同名のカスタムイベントを実行サンプルやデータ欠落に数えない",
  async (context) => {
    const { root, session, request } = await fixture(context);
    const name = "同名イベント.jfr";
    const file = join(session.cwd, name);
    recordJavaExecution(root, file, "collisions");
    const oracle = execFileSync("jfr", ["summary", file], {
      encoding: "utf8",
      timeout: 15_000,
    });
    expect(oracle).toMatch(/jdk\.ExecutionSample\s+1\b/);
    expect(oracle).toMatch(/jdk\.DataLoss\s+1\b/);
    expect(
      await request("analyzeJfr", session.id, name, randomUUID()),
    ).toMatchObject({
      kind: "analyzed",
      profile: {
        samples: 0,
        dataLossEvents: 0,
        methods: [],
        paths: [],
        threads: [],
      },
    });
  },
  60_000,
);

test.skipIf(process.platform === "win32")(
  "範囲外やリンクの JFR を拒否し、入力と JDK の失敗を区別する",
  async (context) => {
    const { root, repo, session, request } = await fixture(context);
    const outside = join(repo, "outside.jfr");
    await writeFile(outside, "FLR\0");
    await symlink(outside, join(session.cwd, "symbolic.jfr"));
    await link(outside, join(session.cwd, "hard.jfr"));
    const analyze = (path: string) =>
      request("analyzeJfr", session.id, path, randomUUID());
    expect(() => analyze("../outside.jfr")).toThrow("相対パス");
    expect(() => analyze(outside)).toThrow("相対パス");
    expect(() =>
      request("analyzeJfr", session.id, "sample.jfr", "bad"),
    ).toThrow("引数が不正");

    vi.stubEnv("GROVE_JFR_JAVA", process.execPath);
    expect(await analyze("symbolic.jfr")).toEqual({ kind: "changed" });
    expect(await analyze("hard.jfr")).toEqual({ kind: "changed" });
    expect(await analyze("missing.jfr")).toEqual({ kind: "changed" });
    await writeFile(join(session.cwd, "text.jfr"), "not a recording");
    expect(await analyze("text.jfr")).toEqual({ kind: "invalid" });
    await truncate(join(session.cwd, "text.jfr"), 64 * 1024 * 1024 + 1);
    expect(await analyze("text.jfr")).toEqual({ kind: "sizeLimit" });

    const launcher = join(session.cwd, "java");
    await writeFile(launcher, "unexpected project program", { mode: 0o700 });
    vi.stubEnv("GROVE_JFR_JAVA", launcher);
    expect(await analyze("text.jfr")).toEqual({ kind: "jdkUnavailable" });
    vi.stubEnv("GROVE_JFR_JAVA", join(root, "missing-java"));
    expect(await analyze("text.jfr")).toEqual({ kind: "jdkUnavailable" });
  },
);

test.skipIf(process.platform === "win32")(
  "分析子プロセスを隔離し、一致する要求で中断して一時コピーを片付ける",
  async (context) => {
    const { root, repo, session, service, request } = await fixture(context);
    const otherSession = await service.api.create(repo, "別セッション");
    const launcher = join(root, "java");
    const marker = join(root, "spawn.json");
    vi.stubEnv("GROVE_JFR_JAVA", launcher);
    vi.stubEnv("JAVA_TOOL_OPTIONS", "synthetic-private-launcher-option");
    vi.stubEnv("CLASSPATH", "synthetic-private-classpath");
    const name = "capture.jfr";
    await writeFile(join(session.cwd, name), "FLR\0test");
    await writeFile(join(otherSession.cwd, name), "FLR\0test");
    await writeFile(
      launcher,
      `#!${process.execPath}
const { readFileSync, readdirSync, writeFileSync } = require("node:fs");
writeFileSync(${JSON.stringify(marker)}, JSON.stringify({
  cwd: process.cwd(),
  argv: process.argv.slice(2),
  injected: Boolean(process.env.JAVA_TOOL_OPTIONS || process.env.CLASSPATH),
  recording: readFileSync(3, "utf8"),
  namedCopy: readdirSync(process.cwd()).includes("recording.jfr"),
}));
setInterval(() => {}, 1000);
`,
      { mode: 0o700 },
    );

    const requestId = randomUUID();
    const pending = request("analyzeJfr", session.id, name, requestId);
    let started:
      | {
          cwd: string;
          argv: string[];
          injected: boolean;
          recording: string;
          namedCopy: boolean;
        }
      | undefined;
    for (let attempt = 0; attempt < 200; attempt++) {
      try {
        started = JSON.parse(await readFile(marker, "utf8"));
        break;
      } catch {
        await delay(10);
      }
    }
    expect(started?.injected).toBe(false);
    expect(started?.argv).toContain("GroveJfrReader.java");
    expect(started?.argv).not.toContain(name);
    expect(started?.cwd).not.toBe(session.cwd);
    expect(started?.recording).toBe("FLR\0test");
    expect(started?.namedCopy).toBe(false);
    request("cancelJfrAnalysis", otherSession.id, requestId);
    request("cancelJfrAnalysis", session.id, randomUUID());
    expect(
      await request("analyzeJfr", otherSession.id, name, randomUUID()),
    ).toEqual({ kind: "busy" });
    request("cancelJfrAnalysis", session.id, requestId);
    expect(await pending).toEqual({ kind: "cancelled" });
    await expect(access(started!.cwd)).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
);

test.skipIf(process.platform === "win32")(
  "JAVA_HOME から java を起動できないときは PATH の JDK を探す",
  async (context) => {
    const { root, session, request } = await fixture(context);
    const bin = join(root, "jdk-bin");
    await mkdir(bin);
    await symlink(process.execPath, join(bin, "java"));
    vi.stubEnv("PATH", bin + delimiter + process.env.PATH);
    vi.stubEnv("JAVA_HOME", join(root, "missing-jdk"));
    vi.stubEnv("GROVE_JFR_JAVA", undefined);
    await writeFile(join(session.cwd, "text.jfr"), "not a recording");
    expect(
      await request("analyzeJfr", session.id, "text.jfr", randomUUID()),
    ).toEqual({ kind: "invalid" });
  },
);

test("作業ツリーの読み取り順を待つ間に分析要求を中断できる", async (context) => {
  const { session, request } = await fixture(context);
  const releaseCheckout = deferred<void>();
  const earlierOperation = withWorktreeLock(
    session.cwd,
    () => releaseCheckout.promise,
  );
  try {
    const id = randomUUID();
    const pending = request("analyzeJfr", session.id, "sample.jfr", id);
    request("cancelJfrAnalysis", session.id, id);
    expect(await Promise.race([pending, delay(200, "still queued")])).toEqual({
      kind: "cancelled",
    });
  } finally {
    releaseCheckout.resolve();
    await earlierOperation;
  }
});

test("外部記録はファイル選択の結果だけを使い、中断後の選択を分析しない", async (context) => {
  const selection = deferred<string | undefined>();
  const chooseRecording = vi.fn(() => selection.promise);
  const { root, session, request } = await fixture(context, chooseRecording);
  const outside = join(root, "outside.jfr");
  const launcher = join(root, "java");
  const started = join(root, "started");
  await writeFile(outside, "FLR\0test");
  await writeFile(
    launcher,
    `#!${process.execPath}
require("node:fs").writeFileSync(${JSON.stringify(started)}, "");
`,
    { mode: 0o700 },
  );
  vi.stubEnv("GROVE_JFR_JAVA", launcher);
  const id = randomUUID();
  expect(() => request("chooseJfr", session.id, id, outside)).toThrow(
    "引数が不正",
  );
  expect(chooseRecording).not.toHaveBeenCalled();
  const result = request("chooseJfr", session.id, id);
  expect(chooseRecording).toHaveBeenCalledOnce();
  request("cancelJfrAnalysis", session.id, id);
  expect(await request("chooseJfr", session.id, randomUUID())).toEqual({
    kind: "busy",
  });
  selection.resolve(outside);
  expect(await result).toEqual({ kind: "cancelled" });
  await expect(access(started)).rejects.toMatchObject({ code: "ENOENT" });
});
