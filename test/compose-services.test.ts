import { errorWithMessage } from "./errorWithMessage.ts";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, expect, vi } from "vitest";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const rootlessHost = "unix:///run/user/1000/docker.sock";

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
    async docker(source: string) {
      await writeFile(
        join(bin, "docker"),
        `#!${process.execPath}\n${source}\n`,
        {
          mode: 0o700,
        },
      );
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

test("表示したコンテナのログの末尾だけを返し、取得後に履歴へ保存しない", async () => {
  await using testApp = await fixture();
  const session = await testApp.service.create(testApp.repo, "注文 API");
  const web = row(session.cwd, "api", "exited", "a");
  await testApp.docker(`
    const args = process.argv.slice(2);
    if (args[0] === 'context' && args[1] === 'show') console.log('default');
    else if (args[0] === 'context' && args[1] === 'inspect') console.log(${JSON.stringify(rootlessHost)});
    else if (args[0] === '--host' && args[1] === ${JSON.stringify(rootlessHost)} && args[2] === 'container') {
      if (args[3] === 'ls' && args.includes(${JSON.stringify(`label=com.docker.compose.project.working_dir=${session.cwd}`)})) {
        console.log(JSON.stringify(${JSON.stringify(web)}));
      } else if (JSON.stringify(args.slice(3)) === JSON.stringify(${JSON.stringify(["logs", "--tail", "200", "--timestamps", "--", web.id])})) {
        const { writeSync } = require('node:fs');
        writeSync(1, '消'.repeat(70_000) + '標準出力1\\n');
        writeSync(2, '標準エラー2\\n');
        writeSync(1, '標準出力3\\n');
      } else process.exit(91);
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
  expect(result).toMatchObject({ kind: "logs", truncated: true });
  if (result.kind !== "logs") throw Error("ログ取得に失敗しました。");
  expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(64 * 1024);
  expect(result.text.startsWith("消")).toBe(true);
  expect(result.text).not.toContain("\uFFFD");
  expect(result.text.endsWith("標準出力1\n標準エラー2\n標準出力3\n")).toBe(
    true,
  );
  expect(testApp.service.store.events(session.id)).toEqual([]);
});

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

test("状態取得の途中でセッションをアーカイブしたら結果を公開せず、復元後は取得し直せる", async () => {
  await using testApp = await fixture();
  const { service } = testApp;
  const session = await service.create(testApp.repo, "請求書");
  const started = join(testApp.scratch, "compose-started");
  const proceed = join(testApp.scratch, "compose-proceed");
  const web = row(session.cwd, "api", "running", "a");
  await testApp.docker(`
    const args = process.argv.slice(2);
    const { existsSync, writeFileSync } = require('node:fs');
    if (args[0] === 'context' && args[1] === 'show') console.log('default');
    else if (args[0] === 'context' && args[1] === 'inspect') console.log(${JSON.stringify(rootlessHost)});
    else if (args[3] === 'ls') {
      writeFileSync(${JSON.stringify(started)}, 'started');
      const polling = setInterval(() => {
        if (!existsSync(${JSON.stringify(proceed)})) return;
        clearInterval(polling);
        console.log(JSON.stringify(${JSON.stringify(web)}));
      }, 10);
    } else process.exit(91);
  `);
  const result = testApp.invoke(
    "composeStatus",
    session.id,
    crypto.randomUUID(),
  );
  await vi.waitFor(async () => {
    expect(await readFile(started, "utf8")).toBe("started");
  });
  service.api.archive(session.id, true);
  await writeFile(proceed, "proceed");
  expect(await result).toEqual({ kind: "worktree" });
  expect(
    await testApp.invoke("composeStatus", session.id, crypto.randomUUID()),
  ).toEqual({ kind: "worktree" });
  service.api.archive(session.id, false);
  expect(
    await testApp.invoke("composeStatus", session.id, crypto.randomUUID()),
  ).toEqual({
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
});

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
