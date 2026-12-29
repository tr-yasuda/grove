import { errorWithMessage } from "./errorWithMessage.ts";
import { ChildProcess, execFileSync, spawnSync } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { randomUUID } from "node:crypto";
import {
  access,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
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
  const root = await realpath(await mkdtemp(join(tmpdir(), "grove-jfr-test-")));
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

// 代替 JDK が自然終了すると、V8 の終了時書き込みと親からの SIGKILL が競合する。
// 親が消えた場合だけ自力で終了し、ランナーの異常終了後に子を残さない。
const waitForTermination = `setInterval(() => {
  if (process.ppid !== ${process.pid}) process.exit(1);
}, 1000);`;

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
    const sampledLines = new Map<number, number>();
    for (const event of events) {
      const firstFrame = /stackTrace = \[\s*([^\n]+)/.exec(event)?.[1];
      const line = /^GrooveProfileFixture\.loop\(int\) line: (\d+)$/.exec(
        firstFrame ?? "",
      )?.[1];
      if (line) {
        const number = Number(line);
        sampledLines.set(number, (sampledLines.get(number) ?? 0) + 1);
      }
    }
    expect(sampledLines.size).toBeGreaterThan(0);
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
        lines: expect.arrayContaining(
          [...sampledLines].map(([line, samples]) =>
            expect.objectContaining({ line, samples }),
          ),
        ),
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
  "実記録の同名クラスを区別し、行0と行番号なしのサンプルを保持する",
  async (context) => {
    const { root, session, request } = await fixture(context);
    const name = "複数のクラスローダー.jfr";
    const file = join(session.cwd, name);
    recordJavaExecution(root, file, "loaders");
    type RecordedFrame = {
      lineNumber: number;
      method: {
        name: string;
        type: { name: string; classLoader: { name: string } };
      };
    };
    const oracle: {
      recording: {
        events: { values: { stackTrace?: { frames: RecordedFrame[] } } }[];
      };
    } = JSON.parse(
      execFileSync(
        "jfr",
        ["print", "--json", "--events", "jdk.ExecutionSample", file],
        {
          encoding: "utf8",
          timeout: 15_000,
          maxBuffer: 16 * 1024 * 1024,
        },
      ),
    );
    const byLoader = new Map<string, Map<number | null, number>>();
    for (const { values } of oracle.recording.events) {
      const frame = values.stackTrace?.frames[0];
      if (
        frame?.method.type.name !== "DuplicateTask" ||
        frame.method.name !== "work"
      )
        continue;
      const { name: loader } = frame.method.type.classLoader;
      const lines = byLoader.get(loader) ?? new Map<number | null, number>();
      const line = frame.lineNumber >= 0 ? frame.lineNumber : null;
      lines.set(line, (lines.get(line) ?? 0) + 1);
      byLoader.set(loader, lines);
    }
    expect([...byLoader.keys()].sort()).toEqual([
      "synthetic-private-loader-first",
      "synthetic-private-loader-second",
      "synthetic-private-loader-with-zero-line",
      "synthetic-private-loader-without-lines",
    ]);
    const firstLines = byLoader.get("synthetic-private-loader-first");
    const secondLines = byLoader.get("synthetic-private-loader-second");
    expect(
      [...(firstLines?.keys() ?? [])].some(
        (line) => line !== null && secondLines?.has(line),
      ),
      JSON.stringify(
        [...byLoader].map(([loader, lines]) => [loader, [...lines]]),
      ),
    ).toBe(true);
    const noLineInformation = byLoader.get(
      "synthetic-private-loader-without-lines",
    );
    expect([...(noLineInformation?.keys() ?? [])]).toEqual([null]);
    const zeroLineInformation = byLoader.get(
      "synthetic-private-loader-with-zero-line",
    );
    expect(zeroLineInformation?.get(0)).toBeGreaterThan(0);
    const result: JfrResult = await request(
      "analyzeJfr",
      session.id,
      name,
      randomUUID(),
    );
    expect(result.kind).toBe("analyzed");
    if (result.kind !== "analyzed") return;
    const method = result.profile.methods.find(
      ({ name }) => name === "DuplicateTask.work",
    );
    if (!method) throw Error("採取したメソッドが結果にありません。");
    const byClass = new Map<string, Map<number | null, number>>();
    for (const { classId, line, samples } of method.lines) {
      const lines = byClass.get(classId) ?? new Map<number | null, number>();
      expect(lines.has(line)).toBe(false);
      lines.set(line, samples);
      byClass.set(classId, lines);
    }
    const distributions = (variant: Map<string, Map<number | null, number>>) =>
      [...variant.values()]
        .map((lines) =>
          JSON.stringify(
            [...lines.entries()].sort(([a], [b]) => (a ?? -1) - (b ?? -1)),
          ),
        )
        .sort();
    expect(distributions(byClass)).toEqual(distributions(byLoader));
    expect(method.self).toBe(
      method.lines.reduce((total, row) => total + row.samples, 0),
    );
    expect(JSON.stringify(result)).not.toContain("synthetic-private-loader");
  },
  60_000,
);

test.skipIf(process.platform === "win32")(
  "52フレームを持つ10万件のサンプルを16 MiBの出力上限内で集計する",
  async (context) => {
    const { root, session, request } = await fixture(context);
    const launcher = join(root, "bounded-jfr-reader");
    const name = "長いスタック.jfr";
    await writeFile(join(session.cwd, name), "FLR\0");
    const samples = 100_000;
    const frames = Array.from({ length: 52 }, () => "10").join(",");
    const maxOutputBytes = 16 * 1024 * 1024;
    expect(Buffer.byteLength(`S\t7\t0\t${frames}\n`) * samples).toBeLessThan(
      maxOutputBytes,
    );
    expect(
      Buffer.byteLength(`S\t7\t0\t${frames}\t12345\t17\n`) * samples,
    ).toBeGreaterThan(maxOutputBytes);
    const methods = Array.from(
      { length: 11 },
      (_value, id) => `M\tTask.work${id}\t()V\n`,
    ).join("");
    const declarations = `GroveJfr/3\n${methods}F\t${frames}\n`;
    const sample = "S\t7\t0\t0\t12345\t17\n";
    await writeFile(
      launcher,
      `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(declarations)} + ${JSON.stringify(sample)}.repeat(${samples}) + ${JSON.stringify("E\t0\n")});\n`,
      { mode: 0o700 },
    );
    vi.stubEnv("GROVE_JFR_JAVA", launcher);
    const result: JfrResult = await request(
      "analyzeJfr",
      session.id,
      name,
      randomUUID(),
    );
    expect(result).toMatchObject({
      kind: "analyzed",
      profile: {
        samples,
        pathCount: 1,
        paths: [{ samples, thread: "7", truncated: false }],
        threads: [{ thread: "7", samples }],
      },
    });
    if (result.kind !== "analyzed") return;
    expect(result.profile.paths[0].frames).toHaveLength(52);
    expect(result.profile.methods[0]).toEqual({
      name: "Task.work10",
      descriptor: "()V",
      self: samples,
      inclusive: samples,
      lines: [{ classId: "12345", line: 17, samples }],
    });
  },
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
    expect(() => analyze("../outside.jfr")).toThrow(
      errorWithMessage("相対パス"),
    );
    expect(() => analyze(outside)).toThrow(errorWithMessage("相対パス"));
    expect(() =>
      request("analyzeJfr", session.id, "sample.jfr", "bad"),
    ).toThrow(errorWithMessage("引数が不正"));

    vi.stubEnv("GROVE_JFR_JAVA", process.execPath);
    expect(await analyze("symbolic.jfr")).toEqual({ kind: "changed" });
    expect(await analyze("hard.jfr")).toEqual({ kind: "changed" });
    expect(await analyze("missing.jfr")).toEqual({ kind: "changed" });
    await writeFile(join(session.cwd, "text.jfr"), "FLR");
    expect(await analyze("text.jfr")).toEqual({ kind: "invalid" });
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
${waitForTermination}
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
    errorWithMessage("引数が不正"),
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

test.skipIf(process.platform === "win32")(
  "選択を取り消した後は再試行でき、外部の JFR を選んだときだけ記録名を返す",
  async (context) => {
    const choose = vi.fn<() => Promise<string | undefined>>();
    const { root, session, request, service } = await fixture(context, choose);
    const launcher = join(root, "jdk-launcher");
    const recording = join(root, "書き出し.JFR");
    await writeFile(recording, "FLR\0test");
    await writeFile(
      launcher,
      `#!${process.execPath}\nconsole.log("GroveJfr/3\\nE\\t2");\n`,
      { mode: 0o700 },
    );
    vi.stubEnv("GROVE_JFR_JAVA", launcher);
    choose
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce("relative.jfr")
      .mockResolvedValueOnce(join(root, "outside.txt"))
      .mockResolvedValueOnce(join(root, "missing", "outside.jfr"))
      .mockResolvedValue(recording);
    const analyze = () => request("chooseJfr", session.id, randomUUID());
    expect(await analyze()).toEqual({ kind: "cancelled" });
    for (let rejected = 0; rejected < 3; rejected++) {
      expect(await analyze()).toEqual({ kind: "changed" });
    }
    expect(await analyze()).toMatchObject({
      kind: "analyzed",
      recordingName: "書き出し.JFR",
      profile: { samples: 0, dataLossEvents: 2 },
    });
    await writeFile(join(session.cwd, "capture.jfr"), "FLR\0worktree");
    const local: JfrResult = await request(
      "analyzeJfr",
      session.id,
      "capture.jfr",
      randomUUID(),
    );
    expect(local).toMatchObject({
      kind: "analyzed",
      profile: { samples: 0, dataLossEvents: 2 },
    });
    expect(local).not.toHaveProperty("recordingName");
    expect(
      await request("analyzeJfr", session.id, "outside.txt", randomUUID()),
    ).toEqual({ kind: "changed" });
    await service.shutdown();
    expect(await analyze()).toEqual({ kind: "cancelled" });
    expect(choose).toHaveBeenCalledTimes(5);
  },
);

test.skipIf(process.platform === "win32")(
  "一時領域とJDKが作業ツリー外の実ファイルを指す場合だけ分析を開始する",
  async (context) => {
    const { root, repo, session, request } = await fixture(context);
    const recording = "capture.jfr";
    await writeFile(join(session.cwd, recording), "FLR\0test");
    const projectExecutable = join(session.cwd, "java");
    await writeFile(
      projectExecutable,
      `#!${process.execPath}\nconsole.log("GroveJfr/3\\nE\\t0");\n`,
      { mode: 0o700 },
    );
    const linkedJdk = join(root, "java-link");
    await symlink(projectExecutable, linkedJdk);
    const analyze = () =>
      request("analyzeJfr", session.id, recording, randomUUID());
    for (const path of [linkedJdk, "relative-java", root]) {
      vi.stubEnv("GROVE_JFR_JAVA", path);
      expect(await analyze()).toEqual({ kind: "jdkUnavailable" });
    }
    const launcher = join(root, "jdk-launcher");
    await writeFile(
      launcher,
      `#!${process.execPath}\nconsole.log("GroveJfr/3\\nE\\t0");\n`,
      { mode: 0o700 },
    );
    vi.stubEnv("GROVE_JFR_JAVA", launcher);
    const linkedTmp = join(root, "linked-temporary");
    await symlink(repo, linkedTmp);
    vi.stubEnv("TMPDIR", linkedTmp);
    expect(await analyze()).toEqual({ kind: "failed" });
    const sibling = `${repo}-temporary`;
    await mkdir(sibling);
    vi.stubEnv("TMPDIR", sibling);
    expect(await analyze()).toMatchObject({
      kind: "analyzed",
      profile: { samples: 0 },
    });
  },
);

test.skipIf(process.platform === "win32")(
  "分析子が途中で失敗した場合や標準出力が不完全な場合に部分集計を表示しない",
  async (context) => {
    const { root, session, request } = await fixture(context);
    const launcher = join(root, "java");
    vi.stubEnv("GROVE_JFR_JAVA", launcher);
    const name = "capture.jfr";
    await writeFile(join(session.cwd, name), "FLR\0test");

    await writeFile(launcher, `#!${join(root, "missing-runtime")}\n`, {
      mode: 0o700,
    });
    expect(await request("analyzeJfr", session.id, name, randomUUID())).toEqual(
      {
        kind: "jdkUnavailable",
      },
    );

    for (const [body, kind] of [
      ["process.exitCode = 2;", "invalid"],
      ["process.exitCode = 3;", "limit"],
      ["process.exitCode = 1;", "jdkUnavailable"],
      ['console.log("GroveJfr/3\\nE\\t0"); process.exitCode = 1;', "failed"],
      ['console.log("GroveJfr/3\\nS\\t1\\t0\\t");', "failed"],
      ["process.stdout.write(Buffer.from([0xc0, 0x80]));", "failed"],
      [
        `process.stderr.write("x".repeat(16 * 1024 * 1024 + 1)); ${waitForTermination}`,
        "limit",
      ],
      [
        'process.stdout.write("GroveJfr/3\\n" + "S\\t\\t0\\t\\t\\t\\n".repeat(100_001) + "E\\t0\\n");',
        "limit",
      ],
    ] as const) {
      await writeFile(launcher, `#!${process.execPath}\n${body}\n`, {
        mode: 0o700,
      });
      expect(
        await request("analyzeJfr", session.id, name, randomUUID()),
        body,
      ).toEqual({ kind });
    }
  },
);

test.skipIf(process.platform === "win32")(
  "解析の開始前に作業ツリーの所有情報を失った場合は記録を読まず、復旧後に再試行できる",
  async (context) => {
    const { root, session, request } = await fixture(context);
    vi.stubEnv("GROVE_JFR_JAVA", process.execPath);
    const name = "sample.jfr";
    await writeFile(join(session.cwd, name), "invalid");
    const git = join(session.cwd, ".git");
    const moved = join(root, "detached-git");
    const analyze = () => request("analyzeJfr", session.id, name, randomUUID());
    await rename(git, moved);
    expect(await analyze()).toEqual({ kind: "changed" });
    await rename(moved, git);
    expect(await analyze()).toEqual({ kind: "invalid" });
  },
);

for (const stream of ["stdout", "stderr"] as const) {
  test.skipIf(process.platform === "win32")(
    `JFR 分析中に ${stream} が壊れたら子を停止し、再試行できる`,
    async (context) => {
      const { root, session, request } = await fixture(context);
      const launcher = join(root, "java");
      vi.stubEnv("GROVE_JFR_JAVA", launcher);
      const name = "capture.jfr";
      await writeFile(join(session.cwd, name), "FLR\0test");
      await writeFile(
        launcher,
        `#!${process.execPath}\n${waitForTermination}\n`,
        {
          mode: 0o700,
        },
      );
      const analyze = () =>
        request("analyzeJfr", session.id, name, randomUUID());
      const children = channel("child_process");
      let interrupted: ChildProcess | undefined;
      function breakPipe(message: unknown) {
        if (!message || typeof message !== "object" || !("process" in message))
          return;
        const child = message.process;
        if (!(child instanceof ChildProcess)) return;
        child.once("spawn", () => {
          if (child.spawnfile !== launcher) return;
          interrupted = child;
          child[stream]?.destroy(new Error("pipe interrupted"));
        });
      }
      children.subscribe(breakPipe);
      try {
        expect(await analyze()).toEqual({ kind: "failed" });
        expect(interrupted?.signalCode).toBe("SIGKILL");
      } finally {
        children.unsubscribe(breakPipe);
      }
      await writeFile(
        launcher,
        `#!${process.execPath}\nprocess.exitCode = 2;\n`,
      );
      expect(await analyze()).toEqual({ kind: "invalid" });
    },
  );
}
