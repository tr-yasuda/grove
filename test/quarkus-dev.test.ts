import assert from "node:assert/strict";
import { execFile, fork } from "node:child_process";
import { once } from "node:events";
import { constants } from "node:fs";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { aroundEach, beforeAll, describe, expect, test, vi } from "vitest";
import * as quarkusHome from "../src/modules/quarkusDev/home.ts";
import { quarkusDevTarget } from "../src/modules/quarkusDev/target.ts";
import { quintLines } from "../specs/quintCli.ts";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import * as processGroup from "../src/platform/processGroup.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { quarkusPom } from "./fixtures/quarkusProject.ts";

const nonLinux = process.platform !== "linux";

type Fixture = {
  service: Service;
  scratch: string;
  cwd: string;
  request: (
    method: string,
    ...args: unknown[]
  ) => ReturnType<typeof dispatchDesktopRequest>;
};

async function waitForHome<T>(
  notification: Promise<T>,
  signal: AbortSignal,
  release: () => void,
) {
  try {
    signal.throwIfAborted();
    return await Promise.race([
      notification,
      once(signal, "abort").then((): never => {
        throw signal.reason;
      }),
    ]);
  } catch (error) {
    release();
    throw error;
  }
}

async function expectPortReleased(port: number) {
  await vi.waitFor(
    async () => {
      const listener = createServer();
      try {
        const listening = once(listener, "listening", {
          signal: AbortSignal.timeout(2_000),
        });
        listener.listen(port, "127.0.0.1");
        await listening;
      } finally {
        listener.close();
      }
    },
    { timeout: 2_000 },
  );
}

// 起動の検査と同じ5秒を、実 Git と SQLite の準備・後片付けにそれぞれ適用する。
const fixturePhaseTimeoutMs = 5000;
let active: { project: Fixture; operation?: Promise<void> } | undefined;

function withQuarkusFixture(check: (fixture: Fixture) => Promise<void>) {
  if (!active) throw Error("Quarkus の試験環境が準備されていません。");
  active.operation = check(active.project);
  return active.operation;
}

let cleanupFinished = Promise.resolve();
aroundEach(async (runTest, { signal }) => {
  // フックの時間切れでも実行中の Promise は中断されない。環境変数を戻すまで次の準備を始めない。
  const previous = cleanupFinished;
  const cleanup = deferred<void>();
  cleanupFinished = cleanup.promise;
  try {
    await previous;
    signal.throwIfAborted();
    await withQuarkusProject(runTest, signal);
  } finally {
    cleanup.resolve();
  }
}, fixturePhaseTimeoutMs);

async function withQuarkusProject(
  runTest: () => Promise<void>,
  signal: AbortSignal,
) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-quarkus-test-"));
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  let service: Service | undefined;
  try {
    service = new Service(join(scratch, "sessions.sqlite"), () => {});
    const repository = join(scratch, "repo");
    await mkdir(join(repository, ".mvn/wrapper"), { recursive: true });
    await writeFile(join(repository, "pom.xml"), quarkusPom());
    await writeFile(
      join(repository, ".mvn/maven.config"),
      "--no-transfer-progress\n",
    );
    await writeFile(join(repository, ".mvn/jvm.config"), "-Xmx128m\n");
    await writeFile(join(repository, ".mvn/extensions.xml"), "<extensions/>\n");
    await writeFile(
      join(repository, ".mvn/wrapper/maven-wrapper.properties"),
      "# Test fixture\n",
    );
    await writeFile(
      join(repository, "mvnw"),
      '#!/bin/sh\nprintf "Grove test Maven cwd=%s\\n" "$PWD"\nprintf "%s\\n" "$@"\nexec sleep 30\n',
      { mode: 0o755 },
    );
    const git = (...args: string[]) =>
      promisify(execFile)("git", args, { cwd: repository, signal });
    await git("init", "-q");
    await git("add", ".");
    await git(...testGitIdentity, "commit", "-qm", "base");
    signal.throwIfAborted();
    const session = await service.api.create(repository, "Quarkus");
    signal.throwIfAborted();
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
    const project: Fixture = {
      service,
      scratch,
      cwd: session.cwd,
      request: (method, ...args) =>
        dispatchDesktopRequest(handlers, method, [session.id, ...args]),
    };
    active = { project };
    try {
      await runTest();
    } finally {
      // 本体が時間切れでも、進行中のセッション作成が終わるまでは作業先と DB を維持する。
      if (active.operation) await Promise.allSettled([active.operation]);
      active = undefined;
    }
  } finally {
    try {
      await service?.shutdown();
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      try {
        service?.store.db.close();
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    }
  }
}

test.skipIf(nonLinux)(
  "確認した作業ツリーで Quarkus 開発コマンドを実行して停止できる",
  async () =>
    withQuarkusFixture(async ({ request, cwd }) => {
      const approval = await request("prepareQuarkusDev");
      expect(approval).toMatchObject({
        kind: "ready",
        cwd,
        executable: join(cwd, "mvnw"),
        inputs: expect.arrayContaining([
          "pom.xml",
          "mvnw",
          ".mvn/maven.config",
          ".mvn/jvm.config",
          ".mvn/extensions.xml",
          ".mvn/wrapper/maven-wrapper.properties",
        ]),
      });
      expect(await request("quarkusDevStatus")).toBeUndefined();
      const launch = await request("startQuarkusDev", approval.token);
      expect(launch).toMatchObject({ kind: "started" });
      await vi.waitFor(() => {
        const status = request("quarkusDevStatus");
        expect(status).toMatchObject({ id: launch.id, phase: "running" });
        expect(status.log).toContain(`Grove test Maven cwd=${cwd}`);
        expect(status.log).toContain(`--file\n${join(cwd, "pom.xml")}\n`);
        expect(status.log).toContain("-Ddebug=false\n");
        expect(status.log).toContain("-Dquarkus.http.host=127.0.0.1\n");
        expect(status.log).toContain("-Dquarkus.management.host=127.0.0.1\n");
        expect(status.log).toContain("-Dquarkus.devservices.enabled=false\n");
        expect(status.log).toContain("-Dquarkus.analytics.disabled=true\n");
        expect(status.log).toContain("quarkus:dev\n");
        expect(status).not.toHaveProperty("url");
      });
      expect(await request("prepareQuarkusDev")).toEqual({ kind: "busy" });
      await request("stopQuarkusDev", crypto.randomUUID());
      expect(request("quarkusDevStatus")).toMatchObject({ phase: "running" });
      await request("stopQuarkusDev", launch.id);
      expect(request("quarkusDevStatus")).toMatchObject({ phase: "stopped" });
    }),
);

test.skipIf(nonLinux).each([
  ["pom.xml", quarkusPom() + "<!-- updated POM -->\n"],
  ["mvnw", "#!/bin/sh\nprintf unexpected-wrapper\n"],
  [".mvn/maven.config", "--offline\n"],
  [".mvn/jvm.config", "-Xmx256m\n"],
  [".mvn/extensions.xml", "<extensions><!-- changed --></extensions>\n"],
  [".mvn/wrapper/maven-wrapper.properties", "# Replacement\n"],
  [".mvn/wrapper/extra.jar", "New wrapper input\n"],
])(
  "起動処理が待機している間に %s が変わると Maven を実行しない",
  async (path, replacement) =>
    withQuarkusFixture(async ({ request, cwd }) => {
      const approval = await request("prepareQuarkusDev");
      expect(approval.kind).toBe("ready");
      const storage = deferred<void>();
      const locked = deferred<void>();
      const hold = withWorktreeLock(cwd, async () => {
        locked.resolve();
        await storage.promise;
      });
      await locked.promise;
      try {
        expect(request("startQuarkusDev", approval.token)).toMatchObject({
          kind: "started",
        });
        await writeFile(join(cwd, path), replacement);
      } finally {
        storage.resolve();
        await hold;
      }
      await vi.waitFor(
        () => {
          expect(request("quarkusDevStatus")).toMatchObject({
            phase: "stopped",
            error: "changed",
            log: "",
          });
        },
        { timeout: 2_500 },
      );
      expect(request("startQuarkusDev", approval.token)).toEqual({
        kind: "changed",
      });
    }),
);

test.skipIf(nonLinux)(
  "作業ツリーの保存を待っている間でも起動要求を停止できる",
  async () =>
    withQuarkusFixture(async ({ request, cwd }) => {
      const approval = await request("prepareQuarkusDev");
      const queued = deferred<void>();
      const locked = deferred<void>();
      const hold = withWorktreeLock(cwd, async () => {
        locked.resolve();
        await queued.promise;
      });
      await locked.promise;
      try {
        const start = request("startQuarkusDev", approval.token);
        expect(start.kind).toBe("started");
        void request("stopQuarkusDev", start.id);
        await vi.waitFor(() =>
          expect(request("quarkusDevStatus")).toMatchObject({
            phase: "stopped",
            log: "",
          }),
        );
      } finally {
        queued.resolve();
        await hold;
      }
      await withWorktreeLock(cwd, async () => {
        expect(request("quarkusDevStatus")).toMatchObject({
          phase: "stopped",
          log: "",
        });
      });
    }),
);

test.skipIf(nonLinux)(
  "別セッションや取り消した確認では起動できず、アーカイブで確認が失効する",
  async () =>
    withQuarkusFixture(async ({ service, request }) => {
      const [session] = service.store.list();
      const other = await service.api.create(session.repo, "Other");
      const first = await request("prepareQuarkusDev");
      const second = await request("prepareQuarkusDev");
      expect(request("startQuarkusDev", first.token)).toEqual({
        kind: "changed",
      });
      expect(service.api.startQuarkusDev(other.id, second.token)).toEqual({
        kind: "changed",
      });
      request("cancelQuarkusDev", second.token);
      expect(request("startQuarkusDev", second.token)).toEqual({
        kind: "changed",
      });
      const third = await request("prepareQuarkusDev");
      service.api.archive(session.id, true);
      expect(request("startQuarkusDev", third.token)).toEqual({
        kind: "changed",
      });
      expect(await request("prepareQuarkusDev")).toEqual({ kind: "changed" });
    }),
);

test.skipIf(nonLinux)(
  "Maven ユーザー設定や呼び出し元の環境変数を継承しない",
  async () =>
    withQuarkusFixture(async ({ cwd, scratch, request }) => {
      await mkdir(join(scratch, "test-home", ".m2"), { recursive: true });
      await writeFile(
        join(scratch, "test-home", ".m2", "settings.xml"),
        "<settings/>",
      );
      vi.stubEnv("HOME", join(scratch, "test-home"));
      vi.stubEnv("MAVEN_OPTS", "fixture-parent-option");
      vi.stubEnv("GROVE_TEST_MAVEN_ENV_MARKER", "fixture-parent-marker");
      const resultFile = join(cwd, "environment-ok");
      await writeFile(
        join(cwd, "mvnw"),
        [
          "#!/bin/sh",
          'test ! -e "$HOME/.m2/settings.xml" || exit 41',
          'test -z "$MAVEN_OPTS" || exit 42',
          'test -z "$GROVE_TEST_MAVEN_ENV_MARKER" || exit 43',
          'test "$MAVEN_SKIP_RC" = true || exit 44',
          'test "$MAVEN_BASEDIR" = "$PWD" || exit 45',
          'rmdir "$HOME" || exit 46',
          "touch environment-ok",
          "",
        ].join("\n"),
      );
      const approval = await request("prepareQuarkusDev");
      expect(approval.kind).toBe("ready");
      const start = request("startQuarkusDev", approval.token);
      expect(start.kind).toBe("started");
      await vi.waitFor(
        () =>
          expect(request("quarkusDevStatus")).toMatchObject({
            id: start.id,
            phase: "stopped",
          }),
        { timeout: 2_500 },
      );
      expect(request("quarkusDevStatus").exit).toMatchObject({ code: 0 });
      await access(resultFile, constants.F_OK);
    }),
);

test.skipIf(nonLinux)(
  "作業ツリー外へのリンクと複数モジュールの POM を拒否する",
  async () =>
    withQuarkusFixture(async ({ request, scratch, cwd }) => {
      await writeFile(join(scratch, "external.xml"), "<extensions/>");
      await rm(join(cwd, ".mvn/extensions.xml"));
      await symlink(
        join(scratch, "external.xml"),
        join(cwd, ".mvn/extensions.xml"),
      );
      expect(await request("prepareQuarkusDev")).toEqual({ kind: "inputs" });
      await rm(join(cwd, ".mvn/extensions.xml"));
      await writeFile(
        join(cwd, "pom.xml"),
        quarkusPom().replace(
          "</project>",
          "<modules><module>app</module></modules></project>",
        ),
      );
      expect(await request("prepareQuarkusDev")).toEqual({ kind: "pom" });
    }),
);

test.skipIf(nonLinux)(
  "先に始まった確認や古い取り消しから新しい承認を保護する",
  async () =>
    withQuarkusFixture(async ({ request, cwd, service }) => {
      const old = await request("prepareQuarkusDev");
      const queued = deferred<void>();
      const locked = deferred<void>();
      const hold = withWorktreeLock(cwd, async () => {
        locked.resolve();
        await queued.promise;
      });
      await locked.promise;
      const stale = request("prepareQuarkusDev");
      const newer = request("prepareQuarkusDev");
      queued.resolve();
      await hold;
      expect(await stale).toEqual({ kind: "changed" });
      const ready = await newer;
      expect(ready.kind).toBe("ready");
      request("cancelQuarkusDev", old.token);
      const start = request("startQuarkusDev", ready.token);
      expect(start.kind).toBe("started");
      await request("stopQuarkusDev", start.id);
      expect(request("quarkusDevStatus")).toMatchObject({ phase: "stopped" });

      const pending = request("prepareQuarkusDev");
      service.quarkusDev.resetRequests();
      expect(await pending).toEqual({ kind: "changed" });
    }),
);

test.skipIf(nonLinux)(
  "Maven が始まらないときと終了コードを返すときを区別する",
  async () =>
    withQuarkusFixture(async ({ cwd, request }) => {
      await writeFile(join(cwd, "mvnw"), "#!/missing-fixture-launcher\n");
      const invalid = await request("prepareQuarkusDev");
      request("startQuarkusDev", invalid.token);
      await vi.waitFor(
        () =>
          expect(request("quarkusDevStatus")).toMatchObject({
            phase: "stopped",
            error: "launch",
          }),
        { timeout: 2_500 },
      );

      await writeFile(
        join(cwd, "mvnw"),
        "#!/bin/sh\necho 'Maven failure fixture' >&2\nexit 29\n",
      );
      const valid = await request("prepareQuarkusDev");
      request("startQuarkusDev", valid.token);
      await vi.waitFor(
        () =>
          expect(request("quarkusDevStatus")).toMatchObject({
            phase: "stopped",
            exit: { code: 29, signal: null },
            log: "Maven failure fixture\n",
          }),
        { timeout: 2_500 },
      );
    }),
);

test.skipIf(nonLinux)(
  "終了未確認のセッションをアーカイブせず、終了を再確認してから閉じる",
  async () =>
    withQuarkusFixture(async ({ request, service }) => {
      const [{ id }] = service.store.list();
      const actualConfirm = processGroup.confirmProcessGroupExited;
      const verifyExit = vi.spyOn(processGroup, "confirmProcessGroupExited");
      verifyExit.mockResolvedValueOnce(false).mockImplementation(actualConfirm);
      const approval = await request("prepareQuarkusDev");
      const launch = request("startQuarkusDev", approval.token);
      await vi.waitFor(() => {
        expect(request("quarkusDevStatus")).toMatchObject({ phase: "running" });
        expect(service.quarkusDev.active).toBe(true);
      });
      await request("stopQuarkusDev", launch.id);
      expect(request("quarkusDevStatus")).toMatchObject({
        phase: "stopping",
        error: "cleanup",
      });
      expect(service.quarkusDev.hasUnconfirmedExit).toBe(true);
      expect(() => service.api.archive(id, true)).toThrow("先に実行を停止");
      expect(await request("prepareQuarkusDev")).toEqual({ kind: "busy" });
      await service.quarkusDev.retryUnconfirmedExit();
      expect(service.quarkusDev.hasUnconfirmedExit).toBe(false);
      expect(service.quarkusDev.active).toBe(false);
      service.api.archive(id, true);
      expect(service.store.get(id).archived).toBe(1);
    }),
);

test.skipIf(nonLinux)(
  "Maven が PATH に無い場合と Wrapper の実行権を失った場合を拒否する",
  async () =>
    withQuarkusFixture(async ({ cwd, scratch }) => {
      await rm(join(cwd, "mvnw"));
      vi.stubEnv("PATH", join(scratch, "empty-path"));
      await expect(quarkusDevTarget(cwd)).rejects.toMatchObject({
        kind: "maven",
      });
      await writeFile(join(cwd, "mvnw"), "#!/bin/sh\nexit 0\n");
      await expect(quarkusDevTarget(cwd)).rejects.toMatchObject({
        kind: "maven",
      });
    }),
);

test.skipIf(nonLinux)(
  "PATH から Maven を選び、プロジェクトに合う JDK が見つからない場合は開始を止める",
  async () =>
    withQuarkusFixture(async ({ cwd, scratch }) => {
      await rm(join(cwd, "mvnw"));
      const bin = join(scratch, "tools");
      await mkdir(bin);
      await writeFile(join(bin, "mvn"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
      await expect(quarkusDevTarget(cwd)).resolves.toMatchObject({
        launcher: { executable: join(bin, "mvn") },
      });
      vi.stubEnv("PATH", bin);
      vi.stubEnv("JAVA_HOME", "");
      await expect(quarkusDevTarget(cwd)).rejects.toMatchObject({
        kind: "jdk",
      });
    }),
);

test.skipIf(nonLinux)(
  "Quarkus のプラグインを POM のリテラルまたはローカルプロパティから見つける",
  async () =>
    withQuarkusFixture(async ({ request, cwd }) => {
      const generated = quarkusPom();
      expect(generated).toContain(
        "<groupId>${quarkus.platform.group-id}</groupId>",
      );
      expect(await request("prepareQuarkusDev")).toMatchObject({
        kind: "ready",
      });
      await writeFile(
        join(cwd, "pom.xml"),
        generated.replace(
          "<quarkus.platform.group-id>io.quarkus.platform",
          "<quarkus.platform.group-id>example.invalid",
        ),
      );
      expect(await request("prepareQuarkusDev")).toEqual({ kind: "pom" });
      await writeFile(
        join(cwd, "pom.xml"),
        generated.replaceAll(
          "${quarkus.platform.group-id}",
          "io.quarkus.platform",
        ),
      );
      expect(await request("prepareQuarkusDev")).toMatchObject({
        kind: "ready",
      });
    }),
);

test.skipIf(nonLinux)(
  "長いログの末尾を表示し、絵文字の途中から始まる場合は文字境界を保つ",
  async () =>
    withQuarkusFixture(async ({ request, cwd }) => {
      await writeFile(
        join(cwd, "maven-log.mjs"),
        'process.stdout.write("🧪" + "a".repeat(32766) + "\\n");\n',
      );
      await writeFile(
        join(cwd, "mvnw"),
        "#!/bin/sh\nexec node maven-log.mjs\n",
      );
      const approval = await request("prepareQuarkusDev");
      request("startQuarkusDev", approval.token);
      await vi.waitFor(
        () =>
          expect(request("quarkusDevStatus")).toMatchObject({
            phase: "stopped",
            clipped: true,
            log: "a".repeat(32766) + "\n",
          }),
        { timeout: 2_500 },
      );
    }),
);

test.skipIf(nonLinux)(
  "停止通知を処理できない監視役と Maven を期限後に終了する",
  { timeout: 8_000 },
  async () =>
    withQuarkusFixture(async ({ request, cwd }) => {
      await writeFile(
        join(cwd, "maven-listener.mjs"),
        [
          'import { createServer } from "node:net";',
          'process.on("SIGTERM", () => {});',
          "const server = createServer();",
          'server.listen(0, "127.0.0.1", () => console.log(process.ppid, server.address().port));',
        ].join("\n"),
      );
      await writeFile(
        join(cwd, "mvnw"),
        "#!/bin/sh\nexec node maven-listener.mjs\n",
      );
      const approval = await request("prepareQuarkusDev");
      const launch = request("startQuarkusDev", approval.token);
      const [guardian, port] = await vi.waitFor(() => {
        const status = request("quarkusDevStatus");
        expect(status).toMatchObject({ phase: "running" });
        const match = /^(\d+) (\d+)$/m.exec(status.log);
        expect(match).not.toBeNull();
        return match!.slice(1).map(Number);
      });
      process.kill(guardian, "SIGSTOP");
      await request("stopQuarkusDev", launch.id);
      expect(request("quarkusDevStatus")).toMatchObject({ phase: "stopped" });
      await expectPortReleased(port);
    }),
);

test.skipIf(nonLinux)(
  "依存キャッシュを作れない場合は Maven を開始せず、障害解消後に再試行できる",
  async () =>
    withQuarkusFixture(async ({ request, scratch }) => {
      const obstruction = join(scratch, "quarkus-maven");
      await writeFile(obstruction, "cache obstacle");
      const first = await request("prepareQuarkusDev");
      expect(first.kind).toBe("ready");
      request("startQuarkusDev", first.token);
      await vi.waitFor(() =>
        expect(request("quarkusDevStatus")).toMatchObject({
          phase: "stopped",
          error: "launch",
          log: "",
        }),
      );
      await rm(obstruction);
      const next = await request("prepareQuarkusDev");
      const launch = request("startQuarkusDev", next.token);
      await vi.waitFor(() =>
        expect(request("quarkusDevStatus")).toMatchObject({ phase: "running" }),
      );
      await request("stopQuarkusDev", launch.id);
      expect(request("quarkusDevStatus")).toMatchObject({ phase: "stopped" });
    }),
);

test.skipIf(nonLinux)(
  "一時ホーム作成中の停止と Grove 終了は片付けを待つ",
  async ({ signal }) =>
    withQuarkusFixture(async ({ request, service }) => {
      const created = deferred<Promise<quarkusHome.QuarkusHome>>();
      const release = deferred<void>();
      const createHome = quarkusHome.createQuarkusHome;
      vi.spyOn(quarkusHome, "createQuarkusHome").mockImplementation(
        async () => {
          const creating = createHome();
          created.resolve(creating);
          const home = await creating;
          await release.promise;
          return home;
        },
      );
      const approval = await request("prepareQuarkusDev");
      const run = request("startQuarkusDev", approval.token);
      const home = await waitForHome(created.promise, signal, release.resolve);
      const stopped = request("stopQuarkusDev", run.id);
      const closed = service.shutdown();
      try {
        expect(request("quarkusDevStatus")).toMatchObject({
          phase: "stopping",
        });
        await access(home.path);
      } finally {
        release.resolve();
        await Promise.all([stopped, closed]);
      }
      await expect(access(home.path)).rejects.toMatchObject({ code: "ENOENT" });
      expect(request("quarkusDevStatus")).toMatchObject({
        phase: "stopped",
        log: "",
      });
    }),
);

test.skipIf(nonLinux)(
  "所有が変わった一時ホームを削除せず、片付けが確認できるまで停止を保留する",
  async () =>
    withQuarkusFixture(async ({ request, service, scratch, cwd }) => {
      await writeFile(
        join(cwd, "mvnw"),
        '#!/bin/sh\nprintf "fixture-home=%s\\n" "$HOME"\nexec sleep 30\n',
      );
      const approval = await request("prepareQuarkusDev");
      const run = request("startQuarkusDev", approval.token);
      const home = await vi.waitFor(() => {
        const value = /fixture-home=(.+)/.exec(
          request("quarkusDevStatus").log,
        )?.[1];
        expect(value).toBeDefined();
        return value!;
      });
      const original = join(scratch, "original-home");
      await rename(home, original);
      await mkdir(home);
      const sentinel = join(home, "preserve");
      await writeFile(sentinel, "replacement");
      try {
        await request("stopQuarkusDev", run.id);
        expect(request("quarkusDevStatus")).toMatchObject({
          phase: "stopping",
          error: "cleanup",
        });
        await access(sentinel);
      } finally {
        await rm(sentinel);
        await rm(home, { recursive: true });
        await rename(original, home);
      }
      await service.quarkusDev.retryUnconfirmedExit();
      await expect(access(home)).rejects.toMatchObject({ code: "ENOENT" });
      expect(request("quarkusDevStatus")).toMatchObject({ phase: "stopped" });
    }),
);

test.skipIf(nonLinux)(
  "監視役の終了と Maven が報告した終了を区別する",
  async () =>
    withQuarkusFixture(async ({ request, cwd }) => {
      await writeFile(
        join(cwd, "mvnw"),
        '#!/bin/sh\nprintf "fixture-guardian=%s\\n" "$PPID"\nexec sleep 30\n',
      );
      const approval = await request("prepareQuarkusDev");
      request("startQuarkusDev", approval.token);
      const guardian = await vi.waitFor(() => {
        const status = request("quarkusDevStatus");
        expect(status).toMatchObject({ phase: "running" });
        const pid = /fixture-guardian=(\d+)/.exec(status.log)?.[1];
        expect(pid).toBeDefined();
        return Number(pid);
      });
      process.kill(guardian, "SIGKILL");
      await vi.waitFor(
        () =>
          expect(request("quarkusDevStatus")).toMatchObject({
            phase: "stopped",
            error: "exited",
            exit: undefined,
          }),
        { timeout: 2_500 },
      );
    }),
);

test.skipIf(nonLinux)(
  "親 POM をローカルパスから解決する構成を拒否する",
  async () =>
    withQuarkusFixture(async ({ cwd, request }) => {
      const coordinates =
        "<groupId>example</groupId><artifactId>parent</artifactId><version>1</version>";
      for (const relative of [
        "",
        "<relativePath>../outside.xml</relativePath>",
      ]) {
        const pom = quarkusPom().replace(
          "<modelVersion>4.0.0</modelVersion>",
          `<modelVersion>4.0.0</modelVersion><parent>${coordinates}${relative}</parent>`,
        );
        await writeFile(join(cwd, "pom.xml"), pom);
        expect(await request("prepareQuarkusDev")).toEqual({
          kind: "parentPom",
        });
      }
      const remote = quarkusPom().replace(
        "<modelVersion>4.0.0</modelVersion>",
        `<modelVersion>4.0.0</modelVersion><parent>${coordinates}<relativePath/></parent>`,
      );
      await writeFile(join(cwd, "pom.xml"), remote);
      expect(await request("prepareQuarkusDev")).toMatchObject({
        kind: "ready",
      });
    }),
);

test.skipIf(nonLinux).each([
  { scenario: "開発中", stopFirst: false },
  { scenario: "監視役の終了直後", stopFirst: true },
])(
  "$scenario に Grove が強制終了しても開発プロセスと一時ホームを片付ける",
  { timeout: 12_000 },
  async ({ stopFirst }) =>
    withQuarkusFixture(async ({ cwd, scratch, service }) => {
      await writeFile(
        join(cwd, "maven-listener.mjs"),
        [
          'import { createServer } from "node:net";',
          'process.on("SIGTERM", () => {});',
          "const server = createServer();",
          'server.listen(0, "127.0.0.1", () => console.log("fixture-orphan", process.ppid, server.address().port, process.env.HOME));',
        ].join("\n"),
      );
      await writeFile(
        join(cwd, "mvnw"),
        "#!/bin/sh\nexec node maven-listener.mjs\n",
      );
      const [session] = service.store.list();
      const owner = fork(
        new URL("./fixtures/quarkusProcessOwner.ts", import.meta.url),
        [join(scratch, "sessions.sqlite"), session.id],
        {
          execArgv: [],
          stdio: ["ignore", "ignore", "inherit", "ipc"],
        },
      );
      let fixtureGroup: number | undefined;
      let cleanupError: unknown;
      try {
        const [{ guardian, port, home }] = await once(owner, "message", {
          signal: AbortSignal.timeout(5_500),
        });
        fixtureGroup = guardian;
        expect(port).toBeGreaterThan(0);
        await access(home);
        if (stopFirst) {
          const pausing = once(owner, "message", {
            signal: AbortSignal.timeout(2_000),
          });
          owner.send("stop-and-pause");
          const [paused] = await pausing;
          assert.equal(paused, "paused");
          await vi.waitFor(
            async () => {
              const stat = await readFile(`/proc/${guardian}/stat`, "utf8");
              assert.equal(
                stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0],
                "Z",
              );
            },
            { timeout: 3_000 },
          );
        }
        const ownerExit = once(owner, "exit", {
          signal: AbortSignal.timeout(2_000),
        });
        owner.kill("SIGKILL");
        await ownerExit;
        await vi.waitFor(
          () => expect(access(home)).rejects.toMatchObject({ code: "ENOENT" }),
          { timeout: 4_500 },
        );
        await expectPortReleased(port);
        fixtureGroup = undefined;
      } finally {
        if (owner.exitCode === null && owner.signalCode === null)
          owner.kill("SIGKILL");
        if (fixtureGroup !== undefined) {
          try {
            process.kill(-fixtureGroup, "SIGKILL");
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ESRCH")
              cleanupError = error;
          }
        }
      }
      expect(cleanupError).toBeUndefined();
    }),
);

test.skipIf(nonLinux)(
  "Quarkus の POM として判定できない記述を起動前に拒否する",
  async () =>
    withQuarkusFixture(async ({ request, cwd }) => {
      const path = join(cwd, "pom.xml");
      const generated = quarkusPom();
      for (const source of [
        "",
        `<!DOCTYPE project>\n${generated}`,
        generated.replace(
          "http://maven.apache.org/POM/4.0.0",
          "urn:example:other",
        ),
        generated.replace(
          "</project>",
          "<profiles><profile><modules><module>extra</module></modules></profile></profiles></project>",
        ),
        generated.replace("quarkus-maven-plugin", "another-maven-plugin"),
        " ".repeat(512 * 1024 + 1),
      ]) {
        await writeFile(path, source);
        expect(await request("prepareQuarkusDev")).toEqual({ kind: "pom" });
      }
      await writeFile(
        path,
        generated.replace(' xmlns="http://maven.apache.org/POM/4.0.0"', ""),
      );
      expect(await request("prepareQuarkusDev")).toMatchObject({
        kind: "ready",
      });
      await rm(join(cwd, ".mvn"), { recursive: true });
      await writeFile(join(cwd, ".mvn"), "Expected a directory");
      expect(await request("prepareQuarkusDev")).toEqual({ kind: "inputs" });
    }),
);

describe.skipIf(nonLinux)("Quarkus の画面リセット", () => {
  let expected: unknown;
  beforeAll(() => {
    expected = JSON.parse(
      quintLines(
        "specs/QuarkusDev.qnt::QuarkusDev",
        "resetWhilePreparing",
      ).join("\n"),
    );
  });

  test("画面リセット中の承認消費と片付けを Quint の操作順に照合する", async ({
    signal,
  }) =>
    withQuarkusFixture(async ({ request, service }) => {
      const phase = () => request("quarkusDevStatus")?.phase ?? "stopped";
      const observed = [phase()];
      const [session] = service.store.list();
      const creating = deferred<void>();
      const release = deferred<void>();
      const createHome = quarkusHome.createQuarkusHome;
      vi.spyOn(quarkusHome, "createQuarkusHome").mockImplementationOnce(
        async () => {
          creating.resolve();
          await release.promise;
          return createHome();
        },
      );
      const approval = await request("prepareQuarkusDev");
      try {
        expect(request("startQuarkusDev", approval.token)).toMatchObject({
          kind: "started",
        });
        await waitForHome(creating.promise, signal, release.resolve);
        observed.push(phase());
        expect(request("startQuarkusDev", approval.token)).toEqual({
          kind: "changed",
        });
        service.quarkusDev.resetRequests();
        observed.push(phase());
        expect(() => service.api.archive(session.id, true)).toThrow(
          "先に実行を停止",
        );
      } finally {
        release.resolve();
      }
      await vi.waitFor(() => expect(phase()).toBe("stopped"));
      observed.push(phase());
      expect(observed).toEqual(expected);
      const another = await request("prepareQuarkusDev");
      expect(another.kind).toBe("ready");
      service.api.archive(session.id, true);
      expect(request("startQuarkusDev", another.token)).toEqual({
        kind: "changed",
      });
    }));
});
