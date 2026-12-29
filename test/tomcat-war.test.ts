import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import {
  access,
  open,
  realpath,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createServer } from "node:http";
import { expect, test, vi } from "vitest";
import { Service } from "../src/service.ts";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import type {
  GuardianMessage,
  TomcatLaunch,
} from "../src/modules/tomcatWar/guardian.ts";
import * as tomcatProcess from "../src/modules/tomcatWar/process.ts";
import { confirmProcessGroupExited } from "../src/platform/processGroup.ts";
import {
  appendTomcatLog,
  probeTomcatEndpoint,
} from "../src/modules/tomcatWar/process.ts";
import {
  createTomcatBase,
  stageTomcatWar,
  tomcatWarTarget,
} from "../src/modules/tomcatWar/target.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import {
  createDiagnosticWar,
  createFailedWar,
  createTomcatProcessFixture,
  createTestWar,
  testTomcatHome,
} from "./fixtures/tomcatWar.ts";

const TOMCAT_SHUTDOWN_WAIT_MS = 10_000;

async function withTestRepository(
  tests: (
    service: Service,
    repository: string,
    scratch: string,
  ) => Promise<void>,
) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-tomcat-test-"));
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  try {
    const repository = join(scratch, "repo");
    await mkdir(repository);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git(...testGitIdentity, "commit", "--allow-empty", "-qm", "base");
    await tests(service, repository, scratch);
  } finally {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await rm(scratch, { recursive: true, force: true });
  }
}

async function waitForLaunch(service: Service, session: string) {
  return vi.waitFor(
    () => {
      const current = service.api.tomcatWarStatus(session);
      expect(current).toBeDefined();
      expect(current!.phase).not.toBe("starting");
      return current!;
    },
    { timeout: 49_000 },
  );
}

test.skipIf(!testTomcatHome)(
  "保存済み WAR を承認してからデプロイし、HTTP 応答を確認して停止できる",
  { timeout: 55_000 },
  async () =>
    await withTestRepository(async (service, repository, scratch) => {
      const session = await service.api.create(repository, "WAR の確認");
      await createTestWar(scratch, session.cwd);
      const warPath = join(session.cwd, "sample.war");
      const approvedWar = await readFile(warPath);
      const approval = await service.api.prepareTomcatWar(
        session.id,
        "sample.war",
        testTomcatHome!,
      );
      expect(approval).toMatchObject({
        kind: "ready",
        war: "sample.war",
        cwd: session.cwd,
        tomcatVersion: expect.stringMatching(/^10\.1\./),
      });
      expect(service.api.tomcatWarStatus(session.id)).toBeUndefined();
      if (approval.kind !== "ready") throw Error(approval.kind);
      const start = service.api.startTomcatWar(session.id, approval.token);
      if (start.kind !== "started") throw Error(start.kind);
      const state = await waitForLaunch(service, session.id);
      expect(state, state.log).toMatchObject({
        phase: "deployed",
        id: start.id,
      });
      expect(state.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
      expect(state.http).toBeUndefined();
      expect(await service.api.probeTomcatWar(session.id, start.id)).toEqual({
        kind: "response",
        status: 200,
      });
      const page = await fetch(state.url!);
      expect(await page.text()).toBe("Grove Tomcat sample");
      expect(() => service.api.archive(session.id, true)).toThrow(
        "先に実行を停止",
      );
      await service.api.stopTomcatWar(session.id, start.id);
      const stopped = service.api.tomcatWarStatus(session.id);
      expect(stopped?.phase).toBe("stopped");
      expect(stopped).not.toHaveProperty("url");
      await expect(fetch(state.url!)).rejects.toThrow(/fetch failed/);
      expect(await readFile(warPath)).toEqual(approvedWar);
      service.api.archive(session.id, true);
    }),
);

test.skipIf(!testTomcatHome)(
  "応答ヘッダーを初期化した WAR の HTTP 503 とデプロイ失敗を区別し、外部設定を読み込まない",
  { timeout: 60_000 },
  async () =>
    await withTestRepository(async (service, repository, scratch) => {
      const tomcat = testTomcatHome!;
      vi.stubEnv("GROVE_TEST_TOMCAT_SECRET", "test-marker");
      vi.stubEnv("CATALINA_OPTS", "-Dgrove.test.injected=inherited");
      const observed = await service.api.create(repository, "503");
      const failed = await service.api.create(repository, "失敗");
      await createDiagnosticWar(scratch, observed.cwd, tomcat);
      await createFailedWar(scratch, failed.cwd);
      vi.stubEnv("JAVA_TOOL_OPTIONS", "-Dgrove.test.injected=inherited");
      const approved = await service.api.prepareTomcatWar(
        observed.id,
        "diagnostic.war",
        tomcat,
      );
      const broken = await service.api.prepareTomcatWar(
        failed.id,
        "broken.war",
        tomcat,
      );
      if (approved.kind !== "ready" || broken.kind !== "ready")
        throw Error(`確認に失敗しました: ${approved.kind}, ${broken.kind}`);
      const running = service.api.startTomcatWar(observed.id, approved.token);
      const starting = service.api.startTomcatWar(failed.id, broken.token);
      if (running.kind !== "started" || starting.kind !== "started")
        throw Error("起動を開始できませんでした。");
      const [diagnostic, deployment] = await Promise.all([
        waitForLaunch(service, observed.id),
        waitForLaunch(service, failed.id),
      ]);
      expect(diagnostic, diagnostic.log).toMatchObject({ phase: "deployed" });
      expect(diagnostic.log).toContain("test-fixture-started port=1");
      expect(diagnostic.url).not.toBe("http://127.0.0.1:1/");
      expect(await service.api.probeTomcatWar(observed.id, running.id)).toEqual(
        {
          kind: "response",
          status: 503,
        },
      );
      const response = await fetch(diagnostic.url!);
      expect(response.status).toBe(503);
      const body = await response.text();
      expect(body).toContain(
        "env=null\njvm=null\ncontext=null\nnaming=disabled\n",
      );
      const base = /^base=(.+)$/m.exec(body)?.[1];
      expect(base).toMatch(/^\/.*\/grove-tomcat-[^/]+$/);
      expect(body).toContain(`home=${base}`);
      expect(deployment, deployment.log).toMatchObject({
        phase: "stopped",
        error: "deployment",
      });
      expect(deployment).not.toHaveProperty("url");
      expect(await service.api.probeTomcatWar(failed.id, starting.id)).toEqual({
        kind: "changed",
      });
      await service.api.stopTomcatWar(observed.id, running.id);
      await expect(access(base!)).rejects.toMatchObject({ code: "ENOENT" });
    }),
);

test.skipIf(!testTomcatHome)(
  "監視役が強制終了しても WAR が起動した同じグループの子を停止する",
  { timeout: 75_000 },
  async () =>
    await withTestRepository(async (service, repository, scratch) => {
      const home = testTomcatHome!;
      const session = await service.api.create(repository, "監視役の終了");
      const fixture = await createDiagnosticWar(scratch, session.cwd, home);
      const target = await tomcatWarTarget(session.cwd, "diagnostic.war", home);
      const monitor = fork(
        new URL("../src/modules/tomcatWar/guardian.ts", import.meta.url),
        [],
        { execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"] },
      );
      let staging: string | undefined;
      let group: number | undefined;
      const startupLimit = AbortSignal.timeout(55_000);
      const online = new Promise<number>((resolve, reject) => {
        startupLimit.addEventListener(
          "abort",
          () => reject(Error("監視役から起動結果を受け取れませんでした。")),
          { once: true },
        );
        monitor.on("message", (message: GuardianMessage) => {
          switch (message.kind) {
            case "staging":
              staging = message.directory;
              break;
            case "launched":
              group = message.pid;
              break;
            case "deployed":
              resolve(message.port);
              break;
            case "finished":
              reject(Error(message.error ?? "起動を中断しました。"));
              break;
          }
        });
        monitor.once("error", reject);
        monitor.once("exit", () =>
          reject(Error("監視役が起動中に終了しました。")),
        );
      });
      const launch: TomcatLaunch = {
        target,
        repository,
        requestKey: randomUUID(),
      };
      try {
        monitor.send(launch);
        const port = await online;
        const response = await fetch(`http://127.0.0.1:${port}/?child=yes`, {
          signal: AbortSignal.timeout(5_000),
        });
        expect(response.status).toBe(503);
        expect(await response.text()).toMatch(/^child-alive=true$/m);
        expect(group).toBeDefined();
        const exited = once(monitor, "exit", {
          signal: AbortSignal.timeout(TOMCAT_SHUTDOWN_WAIT_MS),
        });
        expect(monitor.kill("SIGKILL")).toBe(true);
        await exited;
        expect(await confirmProcessGroupExited(group!)).toBe(true);
      } finally {
        await fixture.releaseChild();
        if (
          monitor.pid &&
          monitor.exitCode === null &&
          monitor.signalCode === null
        ) {
          const exited = once(monitor, "exit", {
            signal: AbortSignal.timeout(TOMCAT_SHUTDOWN_WAIT_MS),
          });
          if (monitor.connected) monitor.send("stop");
          await exited;
        }
        const launchedGroup = group;
        if (launchedGroup !== undefined)
          await vi.waitFor(
            async () => {
              if (!(await confirmProcessGroupExited(launchedGroup)))
                throw Error("試験用のプロセスグループが残っています。");
            },
            { timeout: TOMCAT_SHUTDOWN_WAIT_MS + 3_000 },
          );
        if (staging) await rm(staging, { recursive: true, force: true });
      }
    }),
);

test("監視役の成功・デプロイ失敗・版の不一致・異常終了をセッションごとに扱う", async () => {
  await withTestRepository(async (service, repository, scratch) => {
    const { bin, home, exitMarker } = await createTomcatProcessFixture(scratch);
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
    const first = await service.api.create(repository, "状態確認");
    const second = await service.api.create(repository, "別セッション");
    const accepted = deferred<void>();
    const reply = deferred<void>();
    const server = createServer((_, response) => {
      accepted.resolve();
      void reply.promise.then(() => response.end("unverified fixture"));
    });
    try {
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      const address = server.address();
      if (!address || typeof address === "string")
        throw Error("試験用ポートを取得できませんでした。");
      const launch = async (id: string, cwd: string, prepared: string) => {
        await writeFile(join(cwd, "sample.war"), prepared + "\n");
        const confirmed = await service.api.prepareTomcatWar(
          id,
          "sample.war",
          home,
        );
        if (confirmed.kind !== "ready") throw Error(confirmed.kind);
        const result = service.api.startTomcatWar(id, confirmed.token);
        if (result.kind !== "started") throw Error(result.kind);
        return result.id;
      };
      const firstRun = await launch(first.id, first.cwd, String(address.port));
      expect(await waitForLaunch(service, first.id)).toMatchObject({
        phase: "deployed",
        url: `http://127.0.0.1:${address.port}/`,
      });
      expect(
        await service.api.prepareTomcatWar(first.id, "sample.war", home),
      ).toEqual({ kind: "busy" });
      const firstProbe = service.api.probeTomcatWar(first.id, firstRun);
      expect(
        await Promise.race([
          accepted.promise.then(() => true),
          firstProbe.then(() => false),
        ]),
      ).toBe(true);
      expect(await service.api.probeTomcatWar(first.id, firstRun)).toEqual({
        kind: "busy",
      });
      reply.resolve();
      expect(await firstProbe).toEqual({ kind: "unavailable" });
      expect(service.api.tomcatWarStatus(first.id)?.http).toEqual({
        kind: "unavailable",
      });

      for (const [reported, expected] of [
        ["1111222233334444", "startup"],
        ["linked", "startup"],
        ["deployment", "deployment"],
        ["changed", "changed"],
        ["invalid", "startup"],
        ["exit", "startup"],
      ]) {
        await launch(second.id, second.cwd, reported);
        expect(await waitForLaunch(service, second.id)).toMatchObject({
          phase: "stopped",
          error: expected,
        });
        expect(service.api.tomcatWarStatus(first.id)?.phase).toBe("deployed");
      }
      await launch(second.id, second.cwd, "waiting");
      await vi.waitFor(() =>
        expect(service.api.tomcatWarStatus(second.id)?.log).toContain(
          "fixture waiting for stop",
        ),
      );
      expect(service.api.tomcatWarStatus(second.id)?.phase).toBe("starting");
      service.tomcatWars.resetRequests();
      await vi.waitFor(
        () =>
          expect(service.api.tomcatWarStatus(second.id)?.phase).toBe("stopped"),
        { timeout: TOMCAT_SHUTDOWN_WAIT_MS },
      );
      expect(service.api.tomcatWarStatus(first.id)?.phase).toBe("deployed");
      await service.api.stopTomcatWar(first.id, firstRun);
      expect(service.api.tomcatWarStatus(first.id)).toMatchObject({
        phase: "stopped",
        log: expect.stringContaining("fixture process:"),
      });
      expect(await service.api.probeTomcatWar(first.id, firstRun)).toEqual({
        kind: "changed",
      });
      await launch(second.id, second.cwd, "exits");
      expect((await waitForLaunch(service, second.id)).phase).toBe("deployed");
      await writeFile(exitMarker, "");
      await vi.waitFor(
        () =>
          expect(service.api.tomcatWarStatus(second.id)).toMatchObject({
            phase: "stopped",
            error: "exited",
          }),
        { timeout: TOMCAT_SHUTDOWN_WAIT_MS },
      );
      await writeFile(join(bin, "java"), "#!/missing-fixture-interpreter\n");
      await launch(second.id, second.cwd, "ready");
      expect(await waitForLaunch(service, second.id)).toMatchObject({
        phase: "stopped",
        error: "startup",
      });
    } finally {
      reply.resolve();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
}, 15_000);

test(
  "WAR のリンクを拒否し、確認の使い回しや同じ長さの WAR へのすり替えで起動しない",
  { timeout: 15_000 },
  async () =>
    await withTestRepository(async (service, repository, scratch) => {
      const { bin, home } = await createTomcatProcessFixture(scratch);
      vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
      const first = await service.api.create(repository, "確認元");
      const other = await service.api.create(repository, "別セッション");
      const original = join(first.cwd, "original.war");
      await writeFile(original, "approved bytes");
      await symlink(original, join(first.cwd, "linked.war"));
      expect(
        await service.api.prepareTomcatWar(first.id, "linked.war", home),
      ).toEqual({ kind: "war" });
      expect(
        await service.api.prepareTomcatWar(
          first.id,
          "original.war",
          "relative",
        ),
      ).toEqual({ kind: "tomcat" });

      const staging = join(scratch, "staging");
      await mkdir(staging);
      const existing = join(staging, "application.war");
      await writeFile(existing, "existing file");
      const target = await tomcatWarTarget(first.cwd, "original.war", home);
      await expect(
        stageTomcatWar(staging, target, "", new AbortController().signal),
      ).rejects.toMatchObject({ kind: "staging" });
      expect(await readFile(existing, "utf8")).toBe("existing file");

      const discarded = await service.api.prepareTomcatWar(
        first.id,
        "original.war",
        home,
      );
      if (discarded.kind !== "ready") throw Error(discarded.kind);
      service.tomcatWars.resetRequests();
      expect(service.api.startTomcatWar(first.id, discarded.token)).toEqual({
        kind: "changed",
      });
      const approved = await service.api.prepareTomcatWar(
        first.id,
        "original.war",
        home,
      );
      if (approved.kind !== "ready") throw Error(approved.kind);
      expect(service.api.startTomcatWar(other.id, approved.token)).toEqual({
        kind: "changed",
      });
      await writeFile(original, "replaced bytes");
      const started = service.api.startTomcatWar(first.id, approved.token);
      expect(started.kind).toBe("started");
      expect(service.api.startTomcatWar(first.id, approved.token)).toEqual({
        kind: "changed",
      });
      const state = await waitForLaunch(service, first.id);
      expect(state).toMatchObject({
        phase: "stopped",
        error: "changed",
        log: "",
      });
      expect(state).not.toHaveProperty("url");

      const canceled = await service.api.prepareTomcatWar(
        first.id,
        "original.war",
        home,
      );
      if (canceled.kind !== "ready") throw Error(canceled.kind);
      service.api.cancelTomcatWar(first.id, canceled.token);
      expect(service.api.startTomcatWar(first.id, canceled.token)).toEqual({
        kind: "changed",
      });
    }),
);

test("別の HTTP サーバーが要求のヘッダーを返しても Tomcat の応答にしない", async () => {
  let requests = 0;
  const server = createServer((request, response) => {
    requests++;
    response.writeHead(302, {
      Location: "/redirected",
      "X-Grove-Tomcat-Instance": request.headers["x-grove-tomcat-probe"] ?? "",
    });
    response.end();
  });
  try {
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string")
      throw Error("ポートを取得できませんでした。");
    const signal = new AbortController().signal;
    expect(
      await probeTomcatEndpoint(
        address.port,
        "request-id",
        async () => false,
        signal,
      ),
    ).toEqual({ kind: "unavailable" });
    expect(requests).toBe(1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("ログが上限を超えたときに末尾を保持して文字の途中を表示しない", () => {
  expect(appendTomcatLog("first", "last")).toEqual({
    log: "firstlast",
    clipped: false,
  });
  expect(appendTomcatLog("before🌱", "a".repeat(32 * 1024 - 1))).toEqual({
    log: "a".repeat(32 * 1024 - 1),
    clipped: true,
  });
});

test("停止結果が未確認の実行は接続情報を隠し、片付けを確認できるまで次の起動を待たせる", async () => {
  await withTestRepository(async (service, repository, scratch) => {
    const { bin, home } = await createTomcatProcessFixture(scratch);
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
    const session = await service.api.create(repository, "終了の再確認");
    await writeFile(join(session.cwd, "sample.war"), "fixture");
    const observed =
      deferred<Parameters<typeof tomcatProcess.startTomcatProcess>[2]>();
    const completion = deferred<{ cleaned: boolean }>();
    const answer = deferred<{ kind: "response"; status: number }>();
    const retryCleanup = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const stop = vi.fn(() => completion.resolve({ cleaned: false }));
    vi.spyOn(tomcatProcess, "startTomcatProcess").mockImplementation(
      (_target, _repo, events) => {
        queueMicrotask(events.launched);
        observed.resolve(events);
        return {
          completion: completion.promise,
          probe: () => answer.promise,
          retryCleanup,
          stop,
        };
      },
    );

    const approval = await service.api.prepareTomcatWar(
      session.id,
      "sample.war",
      home,
    );
    if (approval.kind !== "ready") throw Error(approval.kind);
    const started = service.api.startTomcatWar(session.id, approval.token);
    if (started.kind !== "started") throw Error(started.kind);
    expect(service.tomcatWars.active).toBe(true);
    expect(service.tomcatWars.hasUnconfirmedExit).toBe(false);
    const events = await observed.promise;
    events.deployed(45678);
    expect((await waitForLaunch(service, session.id)).phase).toBe("deployed");
    await service.api.stopTomcatWar(session.id, "another-run");
    expect(stop).not.toHaveBeenCalled();
    const pending = service.api.probeTomcatWar(session.id, started.id);
    await service.api.stopTomcatWar(session.id, started.id);
    expect(service.tomcatWars.hasUnconfirmedExit).toBe(true);
    expect(service.api.tomcatWarStatus(session.id)).toMatchObject({
      phase: "stopping",
      error: "cleanup",
    });
    expect(
      await service.api.prepareTomcatWar(session.id, "sample.war", home),
    ).toEqual({ kind: "busy" });
    events.deployed(45679);
    answer.resolve({ kind: "response", status: 200 });
    expect(await pending).toEqual({ kind: "changed" });
    expect(service.api.tomcatWarStatus(session.id)).not.toHaveProperty("url");
    expect(service.api.tomcatWarStatus(session.id)).not.toHaveProperty("http");
    await service.tomcatWars.retryUnconfirmedExit();
    expect(service.tomcatWars.hasUnconfirmedExit).toBe(true);
    await service.tomcatWars.retryUnconfirmedExit();
    expect(service.tomcatWars.hasUnconfirmedExit).toBe(false);
    expect(service.tomcatWars.active).toBe(false);
    expect(service.api.tomcatWarStatus(session.id)?.phase).toBe("stopped");
  });
}, 15_000);

test("作業ツリーを待つ間に確認が切り替わった場合と起動が停止された場合を区別する", async () => {
  await withTestRepository(async (service, repository, scratch) => {
    const { bin, home } = await createTomcatProcessFixture(scratch);
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
    const session = await service.api.create(repository, "待機中の操作");
    await writeFile(join(session.cwd, "sample.war"), "fixture");
    const entered = deferred<void>();
    const release = deferred<void>();
    const setup = withWorktreeLock(session.cwd, () => {
      entered.resolve();
      return release.promise;
    });
    await entered.promise;
    const superseded = service.api.prepareTomcatWar(
      session.id,
      "sample.war",
      home,
    );
    const latest = service.api.prepareTomcatWar(session.id, "sample.war", home);
    release.resolve();
    await setup;
    expect(await superseded).toEqual({ kind: "changed" });
    const approval = await latest;
    if (approval.kind !== "ready") throw Error(approval.kind);
    service.api.cancelTomcatWar(session.id, "superseded-token");

    const enteredAgain = deferred<void>();
    const releaseAgain = deferred<void>();
    const held = withWorktreeLock(session.cwd, () => {
      enteredAgain.resolve();
      return releaseAgain.promise;
    });
    await enteredAgain.promise;
    const startProcess = vi.spyOn(tomcatProcess, "startTomcatProcess");
    try {
      const started = service.api.startTomcatWar(session.id, approval.token);
      if (started.kind !== "started") throw Error(started.kind);
      const stopped = service.api.stopTomcatWar(session.id, started.id);
      releaseAgain.resolve();
      await stopped;
      expect(service.api.tomcatWarStatus(session.id)?.phase).toBe("stopped");
      expect(startProcess).not.toHaveBeenCalled();
    } finally {
      releaseAgain.resolve();
      await held;
    }
  });
}, 15_000);

test("アーカイブ済みのセッションと、監視役を起動できない承認を成功にしない", async () => {
  await withTestRepository(async (service, repository, scratch) => {
    const { bin, home } = await createTomcatProcessFixture(scratch);
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
    const session = await service.api.create(repository, "起動できない環境");
    await writeFile(join(session.cwd, "sample.war"), "fixture");
    const approval = await service.api.prepareTomcatWar(
      session.id,
      "sample.war",
      home,
    );
    if (approval.kind !== "ready") throw Error(approval.kind);
    service.store.archive(session.id, true);
    expect(service.api.startTomcatWar(session.id, approval.token)).toEqual({
      kind: "changed",
    });
    expect(
      await service.api.prepareTomcatWar(session.id, "sample.war", home),
    ).toEqual({ kind: "changed" });
    service.api.archive(session.id, false);
    vi.spyOn(tomcatProcess, "startTomcatProcess")
      .mockImplementationOnce(() => {
        throw Error("監視役を起動できない試験");
      })
      .mockReturnValueOnce({
        completion: Promise.resolve({ cleaned: true }),
        retryCleanup: async () => true,
        probe: async () => ({ kind: "unavailable" }),
        stop: () => {},
      });
    for (let attempts = 0; attempts < 2; attempts++) {
      const confirmed = await service.api.prepareTomcatWar(
        session.id,
        "sample.war",
        home,
      );
      if (confirmed.kind !== "ready") throw Error(confirmed.kind);
      expect(service.api.startTomcatWar(session.id, confirmed.token).kind).toBe(
        "started",
      );
      expect(await waitForLaunch(service, session.id)).toMatchObject({
        phase: "stopped",
        error: "startup",
      });
    }
  });
}, 15_000);

test("準備時に無効な WAR と JDK、対応版でない配布、欠けた Tomcat を個別に拒否する", async () => {
  await withTestRepository(async (service, repository, scratch) => {
    const { bin, home } = await createTomcatProcessFixture(scratch);
    const session = await service.api.create(repository, "実行環境の確認");
    const original = join(session.cwd, "sample.war");
    await writeFile(original, "approved bytes");
    const originalPath = process.env.PATH;
    vi.stubEnv("PATH", "");
    vi.stubEnv("JAVA_HOME", "");
    await expect(
      tomcatWarTarget(session.cwd, "sample.war", home),
    ).rejects.toMatchObject({ kind: "jdk" });
    vi.stubEnv("PATH", `${bin}${delimiter}${originalPath}`);
    await expect(
      tomcatWarTarget(session.cwd, "sample.jar", home),
    ).rejects.toMatchObject({ kind: "war" });
    const large = await open(join(session.cwd, "large.war"), "wx");
    try {
      await large.truncate(256 * 1024 * 1024 + 1);
    } finally {
      await large.close();
    }
    await expect(
      tomcatWarTarget(session.cwd, "large.war", home),
    ).rejects.toMatchObject({ kind: "war" });

    const notes = join(home, "RELEASE-NOTES");
    await writeFile(notes, "x".repeat(64 * 1024 + 1));
    await expect(
      tomcatWarTarget(session.cwd, "sample.war", home),
    ).rejects.toMatchObject({ kind: "tomcat" });
    await writeFile(notes, "Apache Tomcat Version 11.0.1");
    await expect(
      tomcatWarTarget(session.cwd, "sample.war", home),
    ).rejects.toMatchObject({ kind: "tomcat" });
    await writeFile(notes, "Apache Tomcat Version 10.1.63");
    await rm(join(home, "lib", "catalina.jar"));
    await expect(
      tomcatWarTarget(session.cwd, "sample.war", home),
    ).rejects.toMatchObject({ kind: "tomcat" });
  });
});

test("Tomcat のライブラリーと選んだ JDK を再照合し、作業先に実行用コピーを作らない", async () => {
  await withTestRepository(async (service, repository, scratch) => {
    const { bin, home } = await createTomcatProcessFixture(scratch);
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
    const session = await service.api.create(repository, "実行内容の一致");
    await writeFile(join(session.cwd, "sample.war"), "approved bytes");
    const initial = await tomcatWarTarget(session.cwd, "sample.war", home);
    const replaced = join(home, "lib", "catalina.jar");
    await writeFile(replaced, "test version");
    const staging = join(scratch, "temporary");
    await mkdir(staging);
    const signal = new AbortController().signal;
    await expect(
      stageTomcatWar(staging, initial, "source", signal),
    ).rejects.toMatchObject({ kind: "changed" });

    const verified = await tomcatWarTarget(session.cwd, "sample.war", home);
    await writeFile(
      join(bin, "..", "release"),
      'JAVA_VERSION="22"\nMODULES="jdk.compiler jdk.jdi"\n',
    );
    await expect(
      stageTomcatWar(staging, verified, "source", signal),
    ).rejects.toMatchObject({ kind: "changed" });
    await expect(
      createTomcatBase(await realpath("/tmp"), scratch),
    ).rejects.toMatchObject({ kind: "staging" });
  });
});

test("Grove の強制終了で監視役が待ち受け中の実行と一時コピーを片付ける", async () => {
  await withTestRepository(async (service, repository, scratch) => {
    const { bin, home } = await createTomcatProcessFixture(scratch);
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
    const session = await service.api.create(repository, "強制終了の確認");
    await writeFile(join(session.cwd, "sample.war"), "resist-term\n");
    const owner = fork(
      new URL("./fixtures/tomcatProcessOwner.ts", import.meta.url),
      [session.cwd, repository, home],
      { execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"] },
    );
    let log = "";
    let ready = false;
    owner.on("message", (message: { log?: string; ready?: boolean }) => {
      if (message.log) log += message.log;
      if (message.ready) ready = true;
    });
    try {
      const { base, group } = await vi.waitFor(
        () => {
          expect(ready).toBe(true);
          const base = /^fixture directory=(.*)$/m.exec(log)?.[1];
          const group = Number(/^fixture pid=(\d+)/m.exec(log)?.[1]);
          expect(base).toMatch(/^\/.*\/grove-tomcat-[^/]+$/);
          expect(group).toBeGreaterThan(1);
          return { base: base!, group };
        },
        { timeout: 10_000 },
      );
      const exited = once(owner, "exit");
      expect(owner.kill("SIGKILL")).toBe(true);
      await exited;
      await vi.waitFor(
        () => expect(access(base)).rejects.toMatchObject({ code: "ENOENT" }),
        { timeout: TOMCAT_SHUTDOWN_WAIT_MS },
      );
      expect(await confirmProcessGroupExited(group)).toBe(true);
    } finally {
      if (owner.exitCode === null && owner.signalCode === null) {
        const exited = once(owner, "exit");
        owner.kill("SIGKILL");
        await exited;
      }
    }
  });
}, 25_000);
