import { errorWithMessage } from "./errorWithMessage.ts";
import { execFileSync } from "node:child_process";
import { addAbortListener } from "node:events";
import { existsSync } from "node:fs";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test, expect, vi, type TestContext } from "vitest";
import * as gitFiles from "../src/modules/git/files.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { waitForTermination } from "./fixtures/waitForTermination.ts";

const rootlessHost = "unix:///run/user/1000/docker.sock";

function shellArgument(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

async function fixture() {
  const scratch = await mkdtemp(join(tmpdir(), "grove-compose-services-"));
  const repo = join(scratch, "repo");
  const bin = join(scratch, "bin");
  const config = join(scratch, "docker-config");
  await Promise.all([mkdir(repo), mkdir(bin), mkdir(config)]);
  const git = (...args: string[]) =>
    execFileSync("git", [...testGitIdentity, ...args], {
      cwd: repo,
      stdio: "ignore",
    });
  git("init", "-b", "main");
  git("commit", "--allow-empty", "-m", "test");
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  vi.stubEnv("DOCKER_CONFIG", config);
  vi.stubEnv("DOCKER_HOST", rootlessHost);
  vi.stubEnv("DOCKER_CONTEXT", undefined);
  const service = new Service(":memory:", () => {});
  const handlers = {
    ...service.api,
    flushDraftStorage: vi.fn(),
    reloadRenderer: vi.fn(async () => {}),
    setDialogLanguage: vi.fn(),
    pluginCatalog: vi.fn(async () => "[]"),
    choose: vi.fn(async () => undefined),
    terminalDrained: vi.fn(),
    input: vi.fn(),
    terminal: vi.fn(async () => {}),
  };
  return {
    service,
    repo,
    scratch,
    async docker(source: string, interpreter = process.execPath) {
      await writeFile(join(bin, "docker"), `#!${interpreter}\n${source}\n`, {
        mode: 0o700,
      });
    },
    invoke(key: string, ...args: unknown[]) {
      return dispatchDesktopRequest(handlers, key, args);
    },
    async [Symbol.asyncDispose]() {
      await service.shutdown();
      service.store.db.close();
      vi.unstubAllEnvs();
      await rm(scratch, { recursive: true, force: true });
    },
  };
}

function withComposeFixture(
  run: (
    testApp: Awaited<ReturnType<typeof fixture>>,
    signal: AbortSignal,
  ) => Promise<void>,
) {
  return ({ onTestFinished, signal }: TestContext) => {
    const setup = fixture();
    const result = setup.then((testApp) => {
      signal.throwIfAborted();
      return run(testApp, signal);
    });
    // Vitest はタイムアウト後もコールバックを続けるため、次の試験が環境変数を設定する前に後片付けを終える。
    onTestFinished(async () => {
      const [creation] = await Promise.allSettled([setup, result]);
      if (creation.status === "fulfilled")
        await creation.value[Symbol.asyncDispose]();
    });
    return result;
  };
}

function row(cwd: string, service: string, state: string, id: string) {
  return {
    id: id.repeat(64),
    worktree: cwd,
    project: "test-compose",
    service,
    oneOff: "False",
    name: `test-compose-${service}-1`,
    state,
  };
}

test("登録済みの作業ツリーに属する Compose サービスだけを停止済みも含めて返す", async () => {
  await using testApp = await fixture();
  const session = await testApp.service.create(testApp.repo, "検索 API");
  const web = row(session.cwd, "web", "running", "a");
  const worker = row(session.cwd, ".worker", "exited", "b");
  const batch = row(session.cwd, "_batch", "created", "e");
  const foreign = row(
    join(dirname(session.cwd), "another-worktree"),
    "web",
    "exited",
    "c",
  );
  const oneOff = { ...web, id: "d".repeat(64), oneOff: "True" };
  const withoutComposeLabels = {
    ...web,
    id: "f".repeat(64),
    project: "",
    service: "",
    oneOff: "",
  };
  const linkedWeb = {
    ...web,
    name: `consumer/internal,${web.name},other/legacy`,
  };
  await testApp.docker(`
    const args = process.argv.slice(2);
    if (args[0] === 'context' && args[1] === 'show') console.log('default');
    else if (args[0] === 'context' && args[1] === 'inspect') console.log(${JSON.stringify(rootlessHost)});
    else if (args[0] === '--host' && args[1] === ${JSON.stringify(rootlessHost)} &&
      args[2] === 'container' && args[3] === 'ls' && args.includes('--all') &&
      args.includes('--no-trunc') && args.includes(${JSON.stringify(`label=com.docker.compose.project.working_dir=${session.cwd}`)})) {
      for (const row of ${JSON.stringify([foreign, oneOff, withoutComposeLabels, linkedWeb, worker, batch])}) console.log(JSON.stringify(row));
    } else process.exit(91);
  `);
  expect(
    await testApp.invoke("composeStatus", session.id, crypto.randomUUID()),
  ).toEqual({
    kind: "status",
    context: { name: "default", host: rootlessHost },
    containers: [
      {
        id: batch.id,
        project: batch.project,
        service: "_batch",
        name: batch.name,
        state: "created",
      },
      {
        id: worker.id,
        project: worker.project,
        service: ".worker",
        name: worker.name,
        state: "exited",
      },
      {
        id: web.id,
        project: web.project,
        service: "web",
        name: web.name,
        state: "running",
      },
    ],
  });
});

test(
  "表示したコンテナのログの末尾だけを返し、取得後に履歴へ保存しない",
  withComposeFixture(async (testApp, signal) => {
    const session = await testApp.service.create(testApp.repo, "注文 API");
    const web = row(session.cwd, "api", "exited", "a");
    await testApp.docker(
      `
      case "$1:$2" in
        context:show) printf '%s\\n' default; exit ;;
        context:inspect) printf '%s\\n' ${shellArgument(rootlessHost)}; exit ;;
      esac
      [ "$1" = --host ] && [ "$2" = ${shellArgument(rootlessHost)} ] &&
        [ "$3" = container ] || exit 91
      case "$4" in
        ls)
          for argument do
            [ "$argument" = ${shellArgument(`label=com.docker.compose.project.working_dir=${session.cwd}`)} ] || continue
            printf '%s\\n' ${shellArgument(JSON.stringify(web))}
            exit
          done
          exit 91
          ;;
        logs)
          [ "$#" -eq 9 ] && [ "$5" = --tail ] && [ "$6" = 200 ] &&
            [ "$7" = --timestamps ] && [ "$8" = -- ] && [ "$9" = ${shellArgument(web.id)} ] ||
            exit 91
          printf '%s\\n' '${"消".repeat(70_000)}標準出力1'
          printf '%s\\n' '標準エラー2' >&2
          printf '%s\\n' '標準出力3'
          ;;
        *) exit 91 ;;
      esac
      `,
      "/bin/sh",
    );
    signal.throwIfAborted();
    const request = crypto.randomUUID();
    using _cancelOnTimeout = addAbortListener(signal, () => {
      testApp.invoke("composeCancel", session.id, request);
    });
    const result = await testApp.invoke("composeLogs", session.id, request, {
      context: { name: "default", host: rootlessHost },
      container: {
        id: web.id,
        project: web.project,
        service: web.service,
        name: web.name,
      },
    });
    expect(result).toMatchObject({ kind: "logs", truncated: true });
    if (result.kind !== "logs") throw Error("ログ取得に失敗しました。");
    const logSuffix = "標準出力1\n標準エラー2\n標準出力3\n";
    const retainedCharacters = Math.floor(
      (64 * 1024 - Buffer.byteLength(logSuffix)) / Buffer.byteLength("消"),
    );
    expect(result.text).toBe("消".repeat(retainedCharacters) + logSuffix);
    expect(testApp.service.store.events(session.id)).toEqual([]);
  }),
);

test("同じセッションの取得だけを中断して Docker プロセスを終了する", async () => {
  await using testApp = await fixture();
  const session = await testApp.service.create(testApp.repo, "バッチ処理");
  const started = join(testApp.scratch, "docker-pid");
  await testApp.docker(`
    require('node:fs').writeFileSync(${JSON.stringify(started)}, String(process.pid));
    setInterval(() => {}, 1000);
  `);
  const request = crypto.randomUUID();
  const pending = testApp.invoke("composeStatus", session.id, request);
  const pid = await vi.waitFor(async () => {
    const processId = Number(await readFile(started, "utf8"));
    expect(processId).toBeGreaterThan(0);
    return processId;
  });
  expect(
    await testApp.invoke("composeStatus", session.id, crypto.randomUUID()),
  ).toEqual({ kind: "busy" });
  testApp.invoke("composeCancel", "another-session", request);
  testApp.invoke("composeCancel", session.id, crypto.randomUUID());
  expect(() => process.kill(pid, 0)).not.toThrow();
  testApp.invoke("composeCancel", session.id, request);
  const retry = crypto.randomUUID();
  const retried = testApp.invoke("composeStatus", session.id, retry);
  expect(await pending).toEqual({ kind: "cancelled" });
  await vi.waitFor(() =>
    expect(() => process.kill(pid, 0)).toThrow(errorWithMessage(/ESRCH/)),
  );
  const retriedPid = await vi.waitFor(async () => {
    const processId = Number(await readFile(started, "utf8"));
    expect(processId).toBeGreaterThan(0);
    expect(processId).not.toBe(pid);
    return processId;
  });
  expect(
    await testApp.invoke("composeStatus", session.id, crypto.randomUUID()),
  ).toEqual({ kind: "busy" });
  testApp.invoke("composeCancel", session.id, retry);
  expect(await retried).toEqual({ kind: "cancelled" });
  await vi.waitFor(() =>
    expect(() => process.kill(retriedPid, 0)).toThrow(
      errorWithMessage(/ESRCH/),
    ),
  );
});

test("Docker コンテキストやコンテナが表示後に変わった場合はログを取得しない", async () => {
  await using testApp = await fixture();
  const session = await testApp.service.create(testApp.repo, "注文処理");
  const other = await testApp.service.create(testApp.repo, "配送処理");
  const web = row(session.cwd, "api", "running", "a");
  const foreign = row(
    join(dirname(session.cwd), "other-tree"),
    "api",
    "running",
    "b",
  );
  const target = {
    context: { name: "local+compose", host: rootlessHost },
    container: {
      id: web.id,
      project: web.project,
      service: web.service,
      name: web.name,
    },
  };
  await testApp.docker(`
    const args = process.argv.slice(2);
    if (args[0] === 'context' && args[1] === 'show') console.log('local+compose');
    else if (args[0] === 'context' && args[1] === 'inspect') console.log(${JSON.stringify(rootlessHost)});
    else if (args[3] === 'ls' && args.includes(${JSON.stringify(`label=com.docker.compose.project.working_dir=${session.cwd}`)})) {
      console.log(JSON.stringify(${JSON.stringify(web)}));
      console.log(JSON.stringify(${JSON.stringify(foreign)}));
    } else if (args[3] !== 'ls' || !args.includes(${JSON.stringify(`label=com.docker.compose.project.working_dir=${other.cwd}`)})) {
      process.exit(91);
    }
  `);
  expect(
    await testApp.invoke("composeLogs", other.id, crypto.randomUUID(), target),
  ).toEqual({ kind: "changed" });
  for (const selection of [
    { ...target, context: { ...target.context, name: "old-context" } },
    {
      ...target,
      context: { ...target.context, host: "unix:///run/docker-old.sock" },
    },
    { ...target, container: { ...target.container, id: foreign.id } },
    { ...target, container: { ...target.container, project: "old-project" } },
    { ...target, container: { ...target.container, service: "old-service" } },
    { ...target, container: { ...target.container, name: "old-name" } },
  ]) {
    expect(
      await testApp.invoke(
        "composeLogs",
        session.id,
        crypto.randomUUID(),
        selection,
      ),
    ).toEqual({ kind: "changed" });
  }
});

test.each([0, 1])(
  "ログ取得中にコンテナが消えた場合は終了コードが %i でも再取得を案内する",
  async (exitCode) => {
    await using testApp = await fixture();
    const session = await testApp.service.create(testApp.repo, "集計処理");
    const web = row(session.cwd, "api", "running", "a");
    const started = join(testApp.scratch, "logs-read");
    await testApp.docker(`
    const args = process.argv.slice(2);
    const { existsSync, writeFileSync } = require('node:fs');
    if (args[0] === 'context' && args[1] === 'show') console.log('default');
    else if (args[0] === 'context' && args[1] === 'inspect') console.log(${JSON.stringify(rootlessHost)});
    else if (args[1] === ${JSON.stringify(rootlessHost)} && args[3] === 'ls') {
      if (!existsSync(${JSON.stringify(started)})) console.log(JSON.stringify(${JSON.stringify(web)}));
    } else if (args[1] === ${JSON.stringify(rootlessHost)} && args[3] === 'logs') {
      writeFileSync(${JSON.stringify(started)}, '1');
      console.log('other fixture container');
      process.exitCode = ${exitCode};
    } else process.exit(91);
  `);
    const result = await testApp.invoke(
      "composeLogs",
      session.id,
      crypto.randomUUID(),
      {
        context: { name: "default", host: rootlessHost },
        container: {
          id: web.id,
          project: web.project,
          service: web.service,
          name: web.name,
        },
      },
    );
    expect(await readFile(started, "utf8")).toBe("1");
    expect(result?.kind).toBe("changed");
    expect(result).not.toHaveProperty("text");
  },
);

test("リモートコンテキストを使用中はコンテナ一覧を要求しない", async () => {
  await using testApp = await fixture();
  const session = await testApp.service.create(testApp.repo, "問い合わせ");
  await testApp.docker(`
    const args = process.argv.slice(2);
    if (args[0] === 'context' && args[1] === 'show') console.log('remote');
    else if (args[0] === 'context' && args[1] === 'inspect') console.log('ssh://remote.invalid');
    else process.exit(91);
  `);
  expect(
    await testApp.invoke("composeStatus", session.id, crypto.randomUUID()),
  ).toEqual({ kind: "remote" });
  expect(
    await testApp.invoke("composeLogs", session.id, crypto.randomUUID(), {
      context: { name: "remote", host: rootlessHost },
      container: {
        id: "a".repeat(64),
        project: "test-compose",
        service: "api",
        name: "test-compose-api-1",
      },
    }),
  ).toEqual({ kind: "changed" });
});

test(
  "状態取得の途中でセッションをアーカイブしたら結果を公開せず、復元後は取得し直せる",
  withComposeFixture(async (testApp, signal) => {
    const { service } = testApp;
    const session = await service.create(testApp.repo, "請求書");
    const started = join(testApp.scratch, "compose-started");
    const proceed = join(testApp.scratch, "compose-proceed");
    const listingPollIntervalMs = 20;
    const web = row(session.cwd, "api", "running", "a");
    const listContainers = `
      import { existsSync, mkdirSync } from 'node:fs';
      import { setTimeout as delay } from 'node:timers/promises';
      const proceed = ${JSON.stringify(proceed)};
      if (!existsSync(proceed)) {
        mkdirSync(${JSON.stringify(started)});
        while (!existsSync(proceed)) await delay(${listingPollIntervalMs});
      }
      console.log(${JSON.stringify(JSON.stringify(web))});
    `;
    await testApp.docker(
      `
      case "$1:$2" in
        context:show) printf '%s\\n' default; exit ;;
        context:inspect) printf '%s\\n' ${shellArgument(rootlessHost)}; exit ;;
      esac
      [ "$3:$4" = container:ls ] || exit 91
      exec ${shellArgument(process.execPath)} --input-type=module -e ${shellArgument(listContainers)}
      `,
      "/bin/sh",
    );

    let request: string | undefined;
    function requestStatus() {
      signal.throwIfAborted();
      request = crypto.randomUUID();
      return testApp.invoke("composeStatus", session.id, request);
    }
    const cancelStatus = () => {
      if (request) testApp.invoke("composeCancel", session.id, request);
    };
    using _cancelOnTimeout = addAbortListener(signal, cancelStatus);
    let pending = requestStatus();
    try {
      while (!existsSync(started)) {
        const result = await Promise.race([
          delay(listingPollIntervalMs, undefined, { signal }),
          pending,
        ]);
        expect(result).toBeUndefined();
      }
      signal.throwIfAborted();
      service.api.archive(session.id, true);
      await mkdir(proceed);
      expect(await pending).toEqual({ kind: "worktree" });

      pending = requestStatus();
      expect(await pending).toEqual({ kind: "worktree" });

      service.api.archive(session.id, false);
      pending = requestStatus();
      expect(await pending).toEqual({
        kind: "status",
        context: { name: "default", host: rootlessHost },
        containers: [
          {
            id: web.id,
            project: "test-compose",
            service: "api",
            name: "test-compose-api-1",
            state: "running",
          },
        ],
      });
    } finally {
      cancelStatus();
      await pending;
    }
  }),
);

test("Docker がログの読み出しに失敗してもコンテナが同じなら取得失敗として知らせる", async () => {
  await using testApp = await fixture();
  const session = await testApp.service.create(testApp.repo, "決済");
  const web = row(session.cwd, "api", "running", "a");
  const requested = join(testApp.scratch, "logs-requested");
  await testApp.docker(`
    const args = process.argv.slice(2);
    if (args[0] === 'context' && args[1] === 'show') console.log('default');
    else if (args[0] === 'context' && args[1] === 'inspect') console.log(${JSON.stringify(rootlessHost)});
    else if (args[3] === 'ls') console.log(JSON.stringify(${JSON.stringify(web)}));
    else if (args[3] === 'logs' && args.at(-1) === ${JSON.stringify(web.id)}) {
      require('node:fs').writeFileSync(${JSON.stringify(requested)}, args.at(-1));
      console.log('partial result');
      process.exitCode = 1;
    } else process.exit(91);
  `);
  expect(
    await testApp.invoke("composeLogs", session.id, crypto.randomUUID(), {
      context: { name: "default", host: rootlessHost },
      container: {
        id: web.id,
        project: web.project,
        service: web.service,
        name: web.name,
      },
    }),
  ).toEqual({ kind: "failed" });
  expect(await readFile(requested, "utf8")).toBe(web.id);
  expect(testApp.service.store.events(session.id)).toEqual([]);
});

test("作業ツリーが使えても Docker CLI がなければ起動環境を確認する結果を返す", async () => {
  await using testApp = await fixture();
  const session = await testApp.service.create(testApp.repo, "注文");
  const gitPath = execFileSync("/bin/sh", ["-c", "command -v git"], {
    encoding: "utf8",
  }).trim();
  const onlyGit = join(testApp.scratch, "only-git");
  await mkdir(onlyGit);
  await symlink(gitPath, join(onlyGit, "git"));
  vi.stubEnv("PATH", onlyGit);
  expect(
    await testApp.invoke("composeStatus", session.id, crypto.randomUUID()),
  ).toEqual({
    kind: "dockerMissing",
  });
  expect(testApp.service.store.events(session.id)).toEqual([]);
});

test("Compose の取得期限が過ぎると Docker CLI を止めて期限切れを表示する", async () => {
  await using testApp = await fixture();
  const session = await testApp.service.create(testApp.repo, "注文");
  const started = join(testApp.scratch, "docker-pid");
  await testApp.docker(`
    require('node:fs').writeFileSync(${JSON.stringify(started)}, String(process.pid));
    setInterval(() => {}, 1000);
  `);
  const deadline = new AbortController();
  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValueOnce(deadline.signal);
  try {
    const pending = testApp.invoke(
      "composeStatus",
      session.id,
      crypto.randomUUID(),
    );
    const pid = await vi.waitFor(async () => {
      const processId = Number(await readFile(started, "utf8"));
      expect(processId).toBeGreaterThan(0);
      return processId;
    });
    expect(timeout).toHaveBeenCalledWith(8000);
    deadline.abort(new DOMException("Deadline passed", "TimeoutError"));
    expect(await pending).toEqual({ kind: "timeout" });
    await vi.waitFor(() =>
      expect(() => process.kill(pid, 0)).toThrow(errorWithMessage(/ESRCH/)),
    );
  } finally {
    timeout.mockRestore();
    deadline.abort();
  }
});

test("状態取得と同じ作業ツリーから明示した順序で実効構成を取得する", async () => {
  await using testApp = await fixture();
  const session = await testApp.service.create(testApp.repo, "注文 API");
  await writeFile(
    join(session.cwd, "compose.yaml"),
    "services:\n  api:\n    image: alpine:base\n",
  );
  await writeFile(
    join(session.cwd, "compose.local.yaml"),
    "services:\n  api:\n    image: !override alpine:local\n    ports: !reset null\n",
  );
  await testApp.docker(`
    const { readFileSync } = require('node:fs');
    const args = process.argv.slice(2);
    const input = readFileSync(0, 'utf8');
    if (!args.includes('compose') || !args.includes('config') ||
        args[args.indexOf('--profile') + 1] !== 'tools' ||
        input.indexOf('alpine:base') < 0 ||
        input.indexOf('alpine:local') <= input.indexOf('alpine:base')) process.exit(91);
    console.log(JSON.stringify({
      name: 'orders',
      services: {
        api: {
          image: 'alpine:local',
          depends_on: { db: { condition: 'service_healthy' } },
          ports: [{ target: 80, published: '8080', host_ip: '127.0.0.1', protocol: 'TCP' }],
          expose: ['7777'],
          environment: { SECRET: 'synthetic-value-not-for-the-renderer' },
          labels: { synthetic: 'not-for-the-renderer' },
        },
        db: { image: 'postgres:fixture' },
      },
    }));
  `);
  expect(
    await testApp.invoke("composeConfig", session.id, crypto.randomUUID(), {
      files: ["compose.yaml", "compose.local.yaml"],
      profiles: ["tools"],
    }),
  ).toEqual({
    kind: "config",
    project: "orders",
    services: [
      {
        name: "api",
        image: "alpine:local",
        dependencies: ["db"],
        ports: [
          {
            target: 80,
            published: "8080",
            host_ip: "127.0.0.1",
            protocol: "TCP",
          },
        ],
      },
      { name: "db", image: "postgres:fixture", dependencies: [], ports: [] },
    ],
  });
});

test.each([
  ["include を使う", "include: ../outside.yaml\n", "externalConfig"],
  ["YAML の配列を最上位に置く", "- api\n", "invalidConfig"],
  ["未定義のアンカーを参照する", "services: *missing\n", "invalidConfig"],
  [
    "extends をアンカー経由で使う",
    "x-base: &base {extends: {file: ../outside.yaml, service: api}}\nservices:\n  api:\n    <<: *base\n",
    "externalConfig",
  ],
  [
    "env_file を使う",
    "services: {api: {env_file: ../outside.env}}\n",
    "externalConfig",
  ],
  [
    "label_file を使う",
    "services: {api: {label_file: ../outside.labels}}\n",
    "externalConfig",
  ],
  [
    "pre_start のアンカー経由で label_file を使う",
    "x-labels: &labels {label_file: ../outside.labels}\nservices:\n  api:\n    pre_start:\n      - <<: *labels\n",
    "externalConfig",
  ],
  [
    "jobs で extends を使う",
    "jobs: {init: {extends: {file: ../outside.yaml, service: api}}}\n",
    "externalConfig",
  ],
  [
    "数字を引用せずサービス名に指定する",
    "services: {123: {image: alpine}}\n",
    "invalidConfig",
  ],
  [
    "ファイルを参照する secrets を使う",
    "secrets: {token: {file: ../outside}}\n",
    "externalConfig",
  ],
  [
    "ファイルを参照する configs を使う",
    "configs: {setup: {file: ../outside}}\n",
    "externalConfig",
  ],
  [
    "複数文書を1ファイルに含む",
    "services: {}\n---\ninclude: ../outside.yaml\n",
    "invalidConfig",
  ],
  [
    "Compose が認識しないタグを使う",
    "services: !unknown {}\n",
    "invalidConfig",
  ],
  [
    "YAML のバージョンが異なる",
    "%YAML 1.1\n---\nservices: {}\n",
    "invalidConfig",
  ],
])(
  "Compose 定義が%s場合は Docker を呼ばない",
  async (_condition, source, kind) => {
    await using testApp = await fixture();
    const session = await testApp.service.create(testApp.repo, "注文 API");
    const dockerRecord = join(testApp.scratch, "docker-called");
    await writeFile(join(session.cwd, "compose.yaml"), source);
    await testApp.docker(
      `require('node:fs').writeFileSync(${JSON.stringify(dockerRecord)}, '')`,
    );
    expect(
      await testApp.invoke("composeConfig", session.id, crypto.randomUUID(), {
        files: ["compose.yaml"],
        profiles: [],
      }),
    ).toEqual({ kind, path: "compose.yaml" });
    await expect(readFile(dockerRecord)).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
);

test("許可したファイルだけを読み、Docker に起動環境とユーザーの設定を渡さない", async () => {
  await using testApp = await fixture();
  const session = await testApp.service.create(testApp.repo, "注文 API");
  const config = "services: {api: {image: alpine:fixture}}\n";
  await writeFile(join(session.cwd, "compose.yaml"), config);
  await writeFile(
    join(session.cwd, ".env"),
    "SYNTHETIC_ENV_MARKER=not-for-compose\n",
  );
  vi.stubEnv("GROVE_COMPOSE_SYNTHETIC_SECRET", "not-for-compose");
  await testApp.docker(`
    const { existsSync, readFileSync } = require('node:fs');
    const args = process.argv.slice(2);
    const envFile = args[args.indexOf('--env-file') + 1];
    if (process.env.GROVE_COMPOSE_SYNTHETIC_SECRET ||
        process.env.PATH ||
        process.env.DOCKER_HOST ||
        process.env.HOME || process.env.DOCKER_CONFIG ||
        args[args.indexOf('--config') + 1] === ${JSON.stringify(join(testApp.scratch, "docker-config"))} ||
        process.cwd() === ${JSON.stringify(session.cwd)} ||
        existsSync('.env') || readFileSync(envFile, 'utf8') !== '' ||
        !args[args.indexOf('--host') + 1].endsWith('/no-daemon.sock') ||
        !args.includes('--no-env-resolution') ||
        !args.includes('--no-path-resolution')) process.exit(91);
    readFileSync(0);
    console.log(JSON.stringify({name:'orders', services:{}}));
  `);
  expect(
    await testApp.invoke("composeConfig", session.id, crypto.randomUUID(), {
      files: ["compose.yaml"],
      profiles: [],
    }),
  ).toEqual({ kind: "config", project: "orders", services: [] });
});

test.each([
  [
    "変更された",
    "writeFileSync(path, 'services: {different: {image: alpine:changed}}');",
  ],
  ["削除された", "unlinkSync(path);"],
])(
  "CLI 実行中にファイルが%s場合は古い実効構成を返さない",
  async (_condition, change) => {
    await using testApp = await fixture();
    const session = await testApp.service.create(testApp.repo, "注文 API");
    const path = join(session.cwd, "compose.yaml");
    await writeFile(path, "services: {api: {image: alpine:fixture}}\n");
    await testApp.docker(`
    const { readFileSync, writeFileSync, unlinkSync } = require('node:fs');
    const path = ${JSON.stringify(path)};
    readFileSync(0);
    ${change}
    console.log(JSON.stringify({name:'orders', services:{}}));
  `);
    expect(
      await testApp.invoke("composeConfig", session.id, crypto.randomUUID(), {
        files: ["compose.yaml"],
        profiles: [],
      }),
    ).toEqual({ kind: "configChanged", path: "compose.yaml" });
  },
);

test("Compose が失敗しても標準出力と標準エラーを返さない", async () => {
  await using testApp = await fixture();
  const session = await testApp.service.create(testApp.repo, "注文 API");
  await writeFile(
    join(session.cwd, "compose.yaml"),
    "services: {api: {image: alpine:fixture}}\n",
  );
  await testApp.docker(`
    console.log('synthetic configuration output');
    console.error('synthetic configuration error');
    process.exitCode = 1;
  `);
  expect(
    await testApp.invoke("composeConfig", session.id, crypto.randomUUID(), {
      files: ["compose.yaml"],
      profiles: [],
    }),
  ).toEqual({ kind: "failed" });
});

test.each([
  ["中断", false],
  ["Grove の終了", true],
])(
  "構成の取得を%sで止めると Compose プラグインと一時ディレクトリーが残らない",
  async (_operation, shutdown) => {
    await using testApp = await fixture();
    const session = await testApp.service.create(testApp.repo, "注文 API");
    await writeFile(
      join(session.cwd, "compose.yaml"),
      "services: {api: {image: alpine}}\n",
    );
    const record = join(testApp.scratch, "spawned-plugin");
    const latePluginWrite = join(testApp.scratch, "late-plugin-write");
    await testApp.docker(`
    const { spawn } = require('node:child_process');
    const { readFileSync } = require('node:fs');
    readFileSync(0);
    spawn(process.execPath, ['-e', ${JSON.stringify(`
      const { writeFileSync } = require('node:fs');
      writeFileSync(${JSON.stringify(record)}, require("node:path").dirname(require("node:path").dirname(process.cwd())));
      setTimeout(() => writeFileSync(${JSON.stringify(latePluginWrite)}, ''), 500);
    `)}], { stdio: 'ignore' });
    setInterval(() => {}, 1000);
  `);
    const id = crypto.randomUUID();
    const pending = testApp.invoke("composeConfig", session.id, id, {
      files: ["compose.yaml"],
      profiles: [],
    });
    let directory = "";
    await vi.waitFor(async () => {
      directory = await readFile(record, "utf8");
      expect(directory).toContain("grove-compose-config-");
    });
    if (shutdown) await testApp.service.shutdown();
    else {
      await testApp.invoke("composeCancel", session.id, id);
      await pending;
    }
    await expect(readFile(join(directory, "empty.env"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await pending).toEqual({ kind: "cancelled" });
    await new Promise((done) => setTimeout(done, 550));
    await expect(readFile(latePluginWrite)).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
);

test("ファイルや途中のディレクトリーのリンク、上限超過の設定を Compose に渡さない", async () => {
  await using testApp = await fixture();
  const session = await testApp.service.create(testApp.repo, "注文 API");
  const outside = join(testApp.scratch, "outside");
  await mkdir(join(outside, "infra"), { recursive: true });
  const ordinaryFile = join(outside, "infra", "unselected.yaml");
  await writeFile(ordinaryFile, "services: {api: {image: alpine}}\n");
  await symlink(ordinaryFile, join(session.cwd, "linked.yaml"));
  const hardlinkSource = join(outside, "hardlink-target.yaml");
  await writeFile(hardlinkSource, "services: {api: {image: alpine}}\n");
  await link(hardlinkSource, join(session.cwd, "hardlinked.yaml"));
  await symlink(outside, join(session.cwd, "aliased"), "dir");
  await writeFile(
    join(session.cwd, "too-big.yaml"),
    " ".repeat(128 * 1024 + 1),
  );
  const dockerRecord = join(testApp.scratch, "docker-called");
  await testApp.docker(
    `require('node:fs').writeFileSync(${JSON.stringify(dockerRecord)}, '')`,
  );
  for (const path of [
    "linked.yaml",
    "hardlinked.yaml",
    "aliased/infra/unselected.yaml",
  ]) {
    expect(
      await testApp.invoke("composeConfig", session.id, crypto.randomUUID(), {
        files: [path],
        profiles: [],
      }),
    ).toEqual({ kind: "configFile", path });
  }
  expect(
    await testApp.invoke("composeConfig", session.id, crypto.randomUUID(), {
      files: ["too-big.yaml"],
      profiles: [],
    }),
  ).toEqual({ kind: "configTooLarge", path: "too-big.yaml" });
  await expect(readFile(dockerRecord)).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("Docker が PATH に無ければ不足を報告する", async () => {
  await using testApp = await fixture();
  const session = await testApp.service.create(testApp.repo, "注文 API");
  await writeFile(
    join(session.cwd, "compose.yaml"),
    "services: {api: {image: alpine}}\n",
  );
  const git = execFileSync("/bin/sh", ["-c", "command -v git"], {
    encoding: "utf8",
  }).trim();
  const bin = join(testApp.scratch, "bin");
  await symlink(git, join(bin, "git"));
  vi.stubEnv("PATH", bin);
  expect(
    await testApp.invoke("composeConfig", session.id, crypto.randomUUID(), {
      files: ["compose.yaml"],
      profiles: [],
    }),
  ).toEqual({ kind: "dockerMissing" });
});

test.each([
  [
    "上限を超える",
    `console.log(JSON.stringify({name:'orders', services:{}, extra:'x'.repeat(1024*1024)})); ${waitForTermination}`,
  ],
  [
    "型が異なる",
    "console.log(JSON.stringify({name:'orders',services:{api:{ports:[{target:0, protocol:'tcp'}]}}}))",
  ],
  [
    "null のサービスを含む",
    "console.log(JSON.stringify({name:'orders', services:null}))",
  ],
  [
    "サービス一覧を真偽値で返す",
    "console.log(JSON.stringify({name:'orders', services:true}))",
  ],
  [
    "サービスを配列で返す",
    "console.log(JSON.stringify({name:'orders', services:[]}))",
  ],
])("Compose の出力が%s場合は失敗として扱う", async (_condition, program) => {
  await using testApp = await fixture();
  const session = await testApp.service.create(testApp.repo, "注文 API");
  await writeFile(
    join(session.cwd, "compose.yaml"),
    "services: {api: {image: alpine}}\n",
  );
  await testApp.docker(program);
  expect(
    await testApp.invoke("composeConfig", session.id, crypto.randomUUID(), {
      files: ["compose.yaml"],
      profiles: [],
    }),
  ).toEqual({ kind: "failed" });
});

test("Compose が認める __proto__ サービスを依存先とサービス一覧に残す", async () => {
  await using testApp = await fixture();
  const session = await testApp.service.create(testApp.repo, "注文 API");
  await writeFile(
    join(session.cwd, "compose.yaml"),
    "services: {__proto__: {image: alpine}, api: {image: alpine, depends_on: [__proto__]}}\n",
  );
  await testApp.docker(`
    console.log(JSON.stringify({name:'orders', services:{
      ['__proto__']: {image:'alpine'},
      api:{image:'alpine',depends_on:{['__proto__']:{}}}
    }}));
  `);
  expect(
    await testApp.invoke("composeConfig", session.id, crypto.randomUUID(), {
      files: ["compose.yaml"],
      profiles: [],
    }),
  ).toEqual({
    kind: "config",
    project: "orders",
    services: [
      { name: "__proto__", image: "alpine", dependencies: [], ports: [] },
      { name: "api", image: "alpine", dependencies: ["__proto__"], ports: [] },
    ],
  });
});

test("設定を読み込んでいる間に編集すると再取得を案内し Docker は起動しない", async () => {
  await using testApp = await fixture();
  const session = await testApp.service.create(testApp.repo, "注文 API");
  const path = join(session.cwd, "compose.yaml");
  await writeFile(path, "services: {api: {image: alpine}}\n");
  const dockerRecord = join(testApp.scratch, "docker-called");
  await testApp.docker(
    `require('node:fs').writeFileSync(${JSON.stringify(dockerRecord)}, '')`,
  );
  const read = gitFiles.readExactBytes;
  const reading = vi
    .spyOn(gitFiles, "readExactBytes")
    .mockImplementationOnce(async (...args) => {
      const bytes = await read(...args);
      await writeFile(path, "services: {different: {image: alpine:changed}}\n");
      return bytes;
    });
  try {
    expect(
      await testApp.invoke("composeConfig", session.id, crypto.randomUUID(), {
        files: ["compose.yaml"],
        profiles: [],
      }),
    ).toEqual({ kind: "configChanged", path: "compose.yaml" });
    await expect(readFile(dockerRecord)).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    reading.mockRestore();
  }
});

test("コメントだけの上書きを省き、イメージ指定なしのサービスも表示する", async () => {
  await using testApp = await fixture();
  const session = await testApp.service.create(testApp.repo, "注文 API");
  await writeFile(
    join(session.cwd, "compose.yaml"),
    "services: {api: {build: ., secrets: [token]}}\nsecrets: {token: {external: true}}\n",
  );
  await writeFile(
    join(session.cwd, "compose.override.yaml"),
    "# 開発用の上書きはありません\n",
  );
  const unrelatedBin = join(testApp.scratch, "unrelated-bin");
  await mkdir(join(unrelatedBin, "docker"), { recursive: true });
  const relativeBin = join(testApp.scratch, "relative-bin");
  await mkdir(relativeBin);
  await writeFile(join(relativeBin, "docker"), "#!/bin/sh\nexit 92\n", {
    mode: 0o700,
  });
  vi.stubEnv(
    "PATH",
    `${relative(process.cwd(), relativeBin)}:${unrelatedBin}:${process.env.PATH}`,
  );
  await testApp.docker(`
    const input = require('node:fs').readFileSync(0, 'utf8');
    if (!input.includes('build: .') || !input.includes('external: true') ||
        input.includes('---') || input.includes('上書きはありません')) process.exit(91);
    console.log(JSON.stringify({name:'orders',services:{api:{build:{context:'.'}}}}));
  `);
  expect(
    await testApp.invoke("composeConfig", session.id, crypto.randomUUID(), {
      files: ["compose.yaml", "compose.override.yaml"],
      profiles: [],
    }),
  ).toEqual({
    kind: "config",
    project: "orders",
    services: [{ name: "api", dependencies: [], ports: [] }],
  });
  await testApp.service.shutdown();
  expect(
    await testApp.invoke("composeConfig", session.id, crypto.randomUUID(), {
      files: ["compose.yaml"],
      profiles: [],
    }),
  ).toEqual({ kind: "cancelled" });
});
