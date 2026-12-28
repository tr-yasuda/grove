import { execFileSync, type ForkOptions } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi, type TestContext } from "vitest";
import { deferred } from "./deferred.ts";
import * as processGroup from "../src/platform/processGroup.ts";
import { VitePreviews } from "../src/modules/vitePreview/api.ts";
import { createVitePreviewWindow } from "../src/platform/vitePreviewWindow.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { installVite } from "./fixtures/vitePreviewInstallation.ts";
import { vitePreviewException } from "./fixtures/vitePreviewException.ts";
import { browser, type HeaderDecision } from "./fixtures/vitePreviewBrowser.ts";

vi.mock("electron", async () =>
  (await import("./fixtures/vitePreviewBrowser.ts")).mockVitePreviewElectron(),
);

vi.mock(import("node:child_process"), async (importOriginal) => {
  const children = await importOriginal();
  return {
    ...children,
    fork(
      file: string | URL,
      args?: ForkOptions | readonly string[],
      options?: ForkOptions,
    ) {
      const path = file instanceof URL ? fileURLToPath(file) : file;
      const parameters = args && "length" in args ? args : undefined;
      const launchOptions = args && !("length" in args) ? args : options;
      if (basename(path) !== "guardian.js")
        return children.fork(path, parameters, launchOptions);
      const guardian = new URL(
        "../src/modules/vitePreview/guardian.ts",
        import.meta.url,
      );
      const preload = new URL(
        "./fixtures/vitePreviewTypeScript.ts",
        import.meta.url,
      );
      return children.fork(fileURLToPath(guardian), parameters, {
        ...launchOptions,
        env: {
          ...launchOptions?.env,
          NODE_OPTIONS: `--import=${preload.href}`,
          NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE,
        },
      });
    },
  };
});

const exitTimeout = { timeout: 6_000 };
const startTimeout = { timeout: 20_000 };

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

async function worktree(context: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "grove-vite-preview-test-"));
  const repository = join(directory, "repo");
  const service = new Service(join(directory, "grove.sqlite"), () => {});
  const previews = new VitePreviews(service.store, createVitePreviewWindow);
  context.onTestFinished(async () => {
    try {
      await previews.shutdown();
      await service.shutdown();
    } finally {
      service.store.db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
  vi.stubEnv("ADE_WORKTREES", join(directory, "trees"));
  vi.stubEnv("PATH", dirname(process.execPath) + delimiter + process.env.PATH);
  execFileSync("git", ["init", "-q", repository]);
  execFileSync(
    "git",
    [...testGitIdentity, "commit", "-qm", "fixture", "--allow-empty"],
    { cwd: repository },
  );
  const { id, cwd } = await service.api.create(repository, "Vite");
  return { id, cwd, previews };
}

async function approveAndLaunch(previews: VitePreviews, id: string) {
  const approval = await previews.api.prepareVitePreview(id);
  if (approval.kind !== "ready") throw Error(approval.kind);
  const run = previews.api.startVitePreview(id, approval.token);
  if ("kind" in run) throw Error(run.kind);
  if (run.phase !== "starting") throw Error(run.phase);
  return run.id;
}

function upgradeStatus(url: URL, headers?: Record<string, string>) {
  return new Promise<number | undefined>((resolve, reject) => {
    const handshake = request(url, {
      headers: {
        ...headers,
        Origin: url.origin,
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Protocol": "vite-hmr",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
      },
      signal: AbortSignal.timeout(5_000),
    });
    handshake.once("error", reject);
    handshake.once("response", (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    handshake.once("upgrade", (response, socket) => {
      socket.destroy();
      resolve(response.statusCode);
    });
    handshake.end();
  });
}

it.runIf(process.platform === "linux")(
  "Vite の記述子が枯渇して受領通知が途絶えたら停止し、同じセッションで起動し直せる",
  { timeout: 30_000 },
  async (context) => {
    const { id, cwd, previews } = await worktree(context);
    installVite(cwd);
    const bin = join(cwd, "fixture-bin");
    mkdirSync(bin);
    const node = process.execPath.replaceAll("'", "'\"'\"'");
    writeFileSync(
      join(bin, "node"),
      `#!/bin/sh\nulimit -n 64\nexec '${node}' "$@"\n`,
      { mode: 0o700 },
    );
    vi.stubEnv("PATH", bin + delimiter + process.env.PATH);
    writeFileSync(join(cwd, "index.html"), "<h1>socket receipt fixture</h1>");
    const exhaustion = join(cwd, "fd-limit-state");
    writeFileSync(
      join(cwd, "vite.config.mjs"),
      `
import { openSync, writeSync } from "node:fs";
export default { plugins: [{
  name: "socket-receipt-fixture",
  configureServer(server) {
    server.middlewares.use("/exhaust", (_request, response) => {
      response.once("finish", () => {
        const marker = openSync("fd-limit-state", "w");
        for (let count = 0; count < 64; count++) {
          try { openSync("/dev/null", "r"); }
          catch (error) { writeSync(marker, error.code); break; }
        }
      });
      response.end("fixture");
    });
  },
}]};`,
    );

    async function start() {
      const run = await approveAndLaunch(previews, id);
      await vi.waitFor(() => {
        expect(previews.api.vitePreviewStatus(id)).toMatchObject({
          id: run,
          phase: "ready",
        });
      }, startTimeout);
      const [url] = browser.load.mock.lastCall!;
      const reply = vi.fn<(result: HeaderDecision) => void>();
      browser.beforeHeaders.mock.lastCall![0](
        { url, id: 1, resourceType: "mainFrame", requestHeaders: {} },
        reply,
      );
      return {
        run,
        url: new URL(url),
        headers: reply.mock.lastCall?.[0]?.requestHeaders,
      };
    }

    const first = await start();
    const before = await fetch(first.url, {
      headers: first.headers,
      signal: AbortSignal.timeout(5_000),
    });
    expect(await before.text()).toContain("socket receipt fixture");
    const pressured = await fetch(new URL("exhaust", first.url), {
      headers: first.headers,
      signal: AbortSignal.timeout(5_000),
    });
    expect(await pressured.text()).toBe("fixture");
    await vi.waitFor(() => {
      expect(readFileSync(exhaustion, "utf8")).toBe("EMFILE");
    });

    const sockets = Array.from({ length: 2 }, () =>
      connect(Number(first.url.port), first.url.hostname),
    );
    context.onTestFinished(() => sockets.forEach((socket) => socket.destroy()));
    const closed = sockets.map(
      (socket) =>
        new Promise<void>((resolve) => {
          socket.on("error", () => undefined);
          socket.once("close", () => resolve());
        }),
    );
    await Promise.all(sockets.map((socket) => once(socket, "connect")));
    await vi.waitFor(
      () => {
        expect(previews.api.vitePreviewStatus(id)).toMatchObject({
          id: first.run,
          phase: "finished",
          failure: "socketTimeout",
        });
      },
      { timeout: 15_000 },
    );
    await Promise.all(closed);
    expect(browser.destroyed).toHaveBeenCalledOnce();

    const vacant = connect({
      host: first.url.hostname,
      port: Number(first.url.port),
      signal: AbortSignal.timeout(5_000),
    });
    try {
      await expect(once(vacant, "connect")).rejects.toMatchObject({
        code: "ECONNREFUSED",
      });
    } finally {
      vacant.destroy();
    }
    const next = await start();
    expect(next.run).not.toBe(first.run);
    const recovered = await fetch(next.url, {
      headers: next.headers,
      signal: AbortSignal.timeout(5_000),
    });
    expect(await recovered.text()).toContain("socket receipt fixture");
  },
);

it.runIf(process.platform === "linux")(
  "同じ実行の例外をディスクの版と照合し、別の実行とリンクを拒否する",
  { timeout: 30_000 },
  async (context) => {
    const { id, cwd, previews } = await worktree(context);
    installVite(cwd);
    const run = await approveAndLaunch(previews, id);
    await vi.waitFor(() => {
      expect(previews.api.vitePreviewStatus(id)?.phase).toBe("ready");
    }, startTimeout);

    const [url] = browser.load.mock.lastCall!;
    const fixture = vitePreviewException(new URL("main.ts", url).href);
    const path = join(cwd, "main.ts");
    writeFileSync(path, fixture.original);
    const [events] = browser.debugger.mock.lastCall!;
    fixture.register(events);
    browser.debugCommand.mockResolvedValueOnce({
      scriptSource: fixture.scriptSource,
    });
    events.emit("message", {}, "Runtime.exceptionThrown", fixture.exception);
    expect(previews.api.vitePreviewStatus(id)?.exceptionSource).toBe(
      "checking",
    );
    await vi.waitFor(() => {
      expect(previews.api.vitePreviewStatus(id)?.exceptionSource).toBe(
        "available",
      );
    });
    expect(previews.api.vitePreviewStatus(id)).toMatchObject({
      id: run,
      exceptions: 1,
    });

    await expect(
      previews.api.readVitePreviewException("another-session", run, 1),
    ).resolves.toBeUndefined();
    await expect(
      previews.api.readVitePreviewException(id, "previous-run", 1),
    ).resolves.toBeUndefined();
    await expect(
      previews.api.readVitePreviewException(id, run, 2),
    ).resolves.toBeUndefined();
    expect(
      browser.debugCommand.mock.calls.filter(
        ([method]) => method === "Debugger.getScriptSource",
      ),
    ).toHaveLength(1);
    await expect(
      previews.api.readVitePreviewException(id, run, 1),
    ).resolves.toMatchObject({
      location: { session: id, path: "main.ts", line: 2, column: 1 },
      content: fixture.original,
    });

    writeFileSync(path, `\n${fixture.original}`);
    await expect(
      previews.api.readVitePreviewException(id, run, 1),
    ).resolves.toBeUndefined();
    expect(previews.api.vitePreviewStatus(id)?.exceptionSource).toBe("changed");

    writeFileSync(path, fixture.original);
    const delayed = deferred<{ scriptSource: string }>();
    const getSourceCalls = () =>
      browser.debugCommand.mock.calls.filter(
        ([method]) => method === "Debugger.getScriptSource",
      );
    browser.debugCommand.mockReturnValueOnce(delayed.promise);
    events.emit("message", {}, "Runtime.exceptionThrown", fixture.exception);
    events.emit("message", {}, "Runtime.exceptionThrown", fixture.exception);
    expect(getSourceCalls()).toHaveLength(2);
    expect(previews.api.vitePreviewStatus(id)).toMatchObject({
      exceptions: 3,
      exceptionSource: "checking",
    });
    browser.debugCommand.mockResolvedValueOnce({
      scriptSource: fixture.scriptSource,
    });
    delayed.resolve({ scriptSource: fixture.scriptSource });
    await vi.waitFor(() => {
      expect(previews.api.vitePreviewStatus(id)?.exceptionSource).toBe(
        "available",
      );
    });
    expect(getSourceCalls()).toHaveLength(3);
    await expect(
      previews.api.readVitePreviewException(id, run, 2),
    ).resolves.toBeUndefined();
    await expect(
      previews.api.readVitePreviewException(id, run, 3),
    ).resolves.toMatchObject({
      location: { session: id, path: "main.ts", line: 2 },
    });

    // 同じ版でも実ファイルが別の作業先にある場合は開けない。
    const outside = join(cwd, "..", "main.ts");
    writeFileSync(path, fixture.original);
    renameSync(path, outside);
    symlinkSync(outside, path);
    browser.debugCommand.mockResolvedValueOnce({
      scriptSource: fixture.scriptSource,
    });
    events.emit("message", {}, "Runtime.exceptionThrown", fixture.exception);
    await vi.waitFor(() => {
      expect(previews.api.vitePreviewStatus(id)?.exceptionSource).toBe(
        "changed",
      );
    });
    await expect(
      previews.api.readVitePreviewException(id, run, 4),
    ).resolves.toBeUndefined();

    expect(previews.api.reloadVitePreview(id, run)).toBe(true);
    expect(previews.api.vitePreviewStatus(id)?.exceptionSource).toBeUndefined();
    await expect(
      previews.api.readVitePreviewException(id, run, 4),
    ).resolves.toBeUndefined();
  },
);

it.runIf(process.platform === "linux")(
  "承認後に変わった設定を拒み、確認し直したプレビューを表示して停止できる",
  { timeout: 30_000 },
  async (context) => {
    const { id, cwd, previews } = await worktree(context);
    installVite(cwd);
    writeFileSync(join(cwd, "index.html"), "<h1>Vite worktree page</h1>");
    const scriptBefore =
      '\uFEFFimport "./helper.js";\nthrow Error("fixture");\n';
    writeFileSync(join(cwd, "exception.js"), scriptBefore);
    writeFileSync(join(cwd, "helper.js"), "export const fixture = true;\n");
    const simpleScript = 'throw Error("fixture plain");\n';
    writeFileSync(join(cwd, "plain.js"), simpleScript);

    const configuration = join(cwd, "vite.config.mjs");
    const marker = join(cwd, "configuration-loaded");
    writeFileSync(configuration, "export default {};");
    const previousApproval = await previews.api.prepareVitePreview(id);
    if (previousApproval.kind !== "ready") throw Error(previousApproval.kind);
    writeFileSync(
      configuration,
      `import { writeFileSync } from "node:fs";
writeFileSync("configuration-loaded", "loaded");
export default { base: "/worktree/" };`,
    );

    const rejectedRun = previews.api.startVitePreview(
      id,
      previousApproval.token,
    );
    if ("kind" in rejectedRun) throw Error(rejectedRun.kind);
    await vi.waitFor(() => {
      expect(previews.api.vitePreviewStatus(id)).toMatchObject({
        id: rejectedRun.id,
        phase: "finished",
        failure: "changed",
      });
    });
    expect(existsSync(marker)).toBe(false);
    expect(browser.show).not.toHaveBeenCalled();

    const approval = await previews.api.prepareVitePreview(id);
    if (approval.kind !== "ready") throw Error(approval.kind);
    expect(approval.cwd).toBe(cwd);
    expect(browser.show).not.toHaveBeenCalled();
    const run = previews.api.startVitePreview(id, approval.token);
    if ("kind" in run) throw Error(run.kind);
    expect(run.phase).toBe("starting");
    expect(previews.api.startVitePreview(id, approval.token)).toEqual({
      kind: "changed",
    });
    await vi.waitFor(
      () => {
        expect(previews.api.vitePreviewStatus(id)).toMatchObject({
          id: run.id,
          phase: "ready",
        });
      },
      { timeout: 20_000 },
    );
    expect(browser.windowOptions).toHaveBeenCalledWith(
      expect.objectContaining({
        webPreferences: expect.objectContaining({
          sandbox: true,
          nodeIntegration: false,
          contextIsolation: true,
        }),
      }),
    );
    expect(browser.show).toHaveBeenCalledOnce();

    expect(existsSync(marker)).toBe(true);
    const [url] = browser.load.mock.lastCall!;
    expect(new URL(url).pathname).toBe("/worktree/");
    const page = { url, resourceType: "mainFrame", id: 1 };
    const beforeRequest = browser.beforeRequest.mock.lastCall![0];
    const requestDecision = vi.fn();
    beforeRequest(page, requestDecision);
    beforeRequest(
      { ...page, url: "https://example.invalid/" },
      requestDecision,
    );
    expect(requestDecision.mock.calls).toEqual([
      [{ cancel: false }],
      [{ cancel: true }],
    ]);
    const headersReply = vi.fn<(result: HeaderDecision) => void>();
    browser.beforeHeaders.mock.lastCall![0](
      { ...page, requestHeaders: {} },
      headersReply,
    );
    const headers = headersReply.mock.lastCall?.[0]?.requestHeaders;
    expect(headers).toHaveProperty("X-Grove-Preview-Key");
    const unapproved = await fetch(url, {
      headers: { connection: "close" },
      signal: AbortSignal.timeout(5_000),
    });
    expect(unapproved.status).toBe(403);
    await unapproved.arrayBuffer();
    const response = await fetch(url, {
      headers: { ...headers, connection: "close" },
      signal: AbortSignal.timeout(5_000),
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("<h1>Vite worktree page</h1>");

    const javascript = await fetch(new URL("exception.js", url), {
      headers: { ...headers, connection: "close" },
      signal: AbortSignal.timeout(5_000),
    });
    expect(javascript.status).toBe(200);
    const body = await javascript.text();
    const [script, encodedMap] = body.split(
      "\n//# sourceMappingURL=data:application/json;base64,",
    );
    expect(script).toContain('import "/worktree/helper.js"');
    expect(
      JSON.parse(Buffer.from(encodedMap, "base64").toString("utf8")),
    ).toMatchObject({
      sources: ["exception.js"],
      sourcesContent: [scriptBefore],
      x_groveViteIdentity: true,
    });
    const plainInBrowser = await fetch(new URL("plain.js", url), {
      headers: { ...headers, connection: "close" },
      signal: AbortSignal.timeout(5_000),
    });
    expect(plainInBrowser.status).toBe(200);
    const [, plainMap] = (await plainInBrowser.text()).split(
      "\n//# sourceMappingURL=data:application/json;base64,",
    );
    expect(
      JSON.parse(Buffer.from(plainMap, "base64").toString("utf8")),
    ).toMatchObject({
      sources: ["plain.js"],
      sourcesContent: [simpleScript],
    });

    const parallel = await Promise.all(
      Array.from({ length: 8 }, async (_, moduleNumber) => {
        const response = await fetch(
          new URL(`plain.js?fixture=${moduleNumber}`, url),
          {
            headers: { ...headers, connection: "close" },
            signal: AbortSignal.timeout(5_000),
          },
        );
        return {
          status: response.status,
          served: (await response.text()).startsWith(simpleScript),
        };
      }),
    );
    expect(parallel).toEqual(
      Array.from({ length: 8 }, () => ({ status: 200, served: true })),
    );

    const client = await fetch(new URL("@vite/client", url), {
      headers: { ...headers, connection: "close" },
      signal: AbortSignal.timeout(5_000),
    });
    expect(client.status).toBe(200);
    // The Vite client receives its own handshake token in the served module.
    const viteToken = /\bconst wsToken = "([^"]+)";/.exec(
      await client.text(),
    )?.[1];
    if (!viteToken)
      throw Error("Vite クライアントに接続トークンがありません。");
    const upgradeUrl = new URL(url);
    upgradeUrl.searchParams.set("token", viteToken);
    expect(await upgradeStatus(upgradeUrl)).toBe(403);
    expect(await upgradeStatus(upgradeUrl, headers)).toBe(101);

    const missing = await fetch(new URL("missing.js", url), {
      headers: { ...headers, accept: "application/javascript" },
      signal: AbortSignal.timeout(5_000),
    });
    expect(missing.status).toBe(404);
    await missing.arrayBuffer();
    browser.completed.mock.lastCall![0]({
      ...page,
      url: missing.url,
      resourceType: "script",
      statusCode: missing.status,
    });
    const [debuggerEvents] = browser.debugger.mock.lastCall!;
    debuggerEvents.emit("message", {}, "Runtime.exceptionThrown");
    expect(previews.api.vitePreviewStatus(id)).toMatchObject({
      exceptions: 1,
      httpErrors: 1,
      lastHttpStatus: 404,
    });

    const editor = await fetch(new URL("__open-in-editor", url), {
      headers: { ...headers, connection: "close" },
      signal: AbortSignal.timeout(5_000),
    });
    expect(editor.status).toBe(403);
    await editor.arrayBuffer();

    expect(previews.api.reloadVitePreview(id, run.id)).toBe(true);
    expect(browser.reload).toHaveBeenCalledOnce();
    previews.api.stopVitePreview(id, run.id);
    await vi.waitFor(
      () => {
        expect(previews.api.vitePreviewStatus(id)).toMatchObject({
          phase: "finished",
        });
      },
      { timeout: 6_000 },
    );
    expect(browser.destroyed).toHaveBeenCalledOnce();
    expect(browser.closeConnections).toHaveBeenCalledOnce();
    expect(browser.clearData).toHaveBeenCalledOnce();
    expect(browser.clearAuthCache).toHaveBeenCalledOnce();
    const socket = connect({
      host: "127.0.0.1",
      port: Number(new URL(url).port),
      signal: AbortSignal.timeout(5_000),
    });
    try {
      await expect(once(socket, "connect")).rejects.toMatchObject({
        code: "ECONNREFUSED",
      });
    } finally {
      socket.destroy();
    }
  },
);

it.runIf(process.platform === "linux")(
  "依存の不足と未対応版を案内し、古い確認と取消済みの承認で起動しない",
  { timeout: 15_000 },
  async (context) => {
    const { id, cwd, previews } = await worktree(context);
    await expect(previews.api.prepareVitePreview(id)).resolves.toEqual({
      kind: "unavailable",
    });
    installVite(cwd);
    const manifest = join(cwd, "node_modules", "vite", "package.json");
    const current = readFileSync(manifest, "utf8");
    writeFileSync(
      manifest,
      JSON.stringify({ ...JSON.parse(current), version: "8.0.0" }),
    );
    await expect(previews.api.prepareVitePreview(id)).resolves.toEqual({
      kind: "viteVersion",
    });
    writeFileSync(manifest, current);

    const first = previews.api.prepareVitePreview(id);
    const next = previews.api.prepareVitePreview(id);
    await expect(first).resolves.toEqual({ kind: "changed" });
    const approval = await next;
    if (approval.kind !== "ready") throw Error(approval.kind);
    previews.api.cancelVitePreviewApproval(id, approval.token);
    expect(previews.api.startVitePreview(id, approval.token)).toEqual({
      kind: "changed",
    });
    expect(previews.api.vitePreviewStatus(id)).toBeUndefined();
    expect(browser.show).not.toHaveBeenCalled();
  },
);

it.runIf(process.platform === "linux")(
  "設定の読込に失敗したら停止し、設定を修正した後に再起動できる",
  { timeout: 30_000 },
  async (context) => {
    const { id, cwd, previews } = await worktree(context);
    installVite(cwd);
    const config = join(cwd, "vite.config.mjs");
    writeFileSync(config, 'throw Error("fixture Vite configuration failed");');
    const failed = await approveAndLaunch(previews, id);
    await vi.waitFor(() => {
      expect(previews.api.vitePreviewStatus(id)).toMatchObject({
        id: failed,
        phase: "finished",
        failure: "startup",
      });
    }, exitTimeout);
    expect(browser.show).not.toHaveBeenCalled();
    writeFileSync(config, "export default {};");
    const restarted = await approveAndLaunch(previews, id);
    await vi.waitFor(() => {
      expect(previews.api.vitePreviewStatus(id)).toMatchObject({
        id: restarted,
        phase: "ready",
      });
    }, startTimeout);
    expect(browser.show).toHaveBeenCalledOnce();

    const [contents] = browser.contents.mock.lastCall!;
    browser.clearData.mockRejectedValueOnce(
      Error("fixture session cleanup failed"),
    );
    contents.emit("render-process-gone");
    await vi.waitFor(() => {
      expect(previews.api.vitePreviewStatus(id)).toMatchObject({
        id: restarted,
        phase: "finished",
        failure: "renderer",
      });
    }, exitTimeout);
    expect(browser.destroyed).toHaveBeenCalledOnce();
  },
);

it.runIf(process.platform === "linux")(
  "ウィンドウ準備中に停止すると、遅れて準備が終わっても表示しない",
  { timeout: 30_000 },
  async (context) => {
    const { id, cwd, previews } = await worktree(context);
    installVite(cwd);
    const proxy = deferred<void>();
    browser.setProxy.mockReturnValueOnce(proxy.promise);
    try {
      const run = await approveAndLaunch(previews, id);
      await vi.waitFor(
        () => expect(browser.setProxy).toHaveBeenCalledOnce(),
        startTimeout,
      );
      previews.api.stopVitePreview(id, run);
      expect(browser.destroyed).toHaveBeenCalledOnce();
      expect(previews.api.vitePreviewStatus(id)).toMatchObject({
        phase: "stopping",
      });
      await expect(previews.api.prepareVitePreview(id)).resolves.toEqual({
        kind: "busy",
      });

      proxy.resolve(undefined);
      await vi.waitFor(() => {
        expect(previews.api.vitePreviewStatus(id)).toMatchObject({
          phase: "finished",
        });
      }, exitTimeout);
      expect(browser.show).not.toHaveBeenCalled();
      expect(browser.load).not.toHaveBeenCalled();
    } finally {
      proxy.resolve(undefined);
    }
  },
);

it.runIf(process.platform === "linux")(
  "プロセスの終了を確認できなければ作業先を保持し、再確認後に起動できる",
  { timeout: 30_000 },
  async (context) => {
    const { id, cwd, previews } = await worktree(context);
    installVite(cwd);
    const run = await approveAndLaunch(previews, id);
    await vi.waitFor(() => {
      expect(previews.api.vitePreviewStatus(id)).toMatchObject({
        id: run,
        phase: "ready",
      });
    }, startTimeout);
    // カーネルで終了確認ができない結果だけ再現し、実プロセスはテスト中に残さない。
    vi.spyOn(processGroup, "confirmProcessGroupExited").mockResolvedValueOnce(
      false,
    );
    previews.api.stopVitePreview(id, run);
    await vi.waitFor(() => {
      expect(previews.api.vitePreviewStatus(id)).toMatchObject({
        phase: "stopping",
        failure: "cleanup",
      });
    }, exitTimeout);
    expect(previews.active).toBe(true);
    expect(previews.hasUnconfirmedExit).toBe(true);
    await expect(previews.api.prepareVitePreview(id)).resolves.toEqual({
      kind: "busy",
    });
    expect(previews.api.reloadVitePreview(id, run)).toBe(false);

    await previews.retryUnconfirmedExit();
    expect(previews.active).toBe(false);
    expect(previews.hasUnconfirmedExit).toBe(false);
    expect(previews.api.vitePreviewStatus(id)).toMatchObject({
      phase: "finished",
      failure: undefined,
    });
    await expect(previews.api.prepareVitePreview(id)).resolves.toMatchObject({
      kind: "ready",
    });
  },
);

it.runIf(process.platform === "linux")(
  "表示中にViteが終了したらプレビューを閉じ、起動中の失敗と区別する",
  { timeout: 30_000 },
  async (context) => {
    const { id, cwd, previews } = await worktree(context);
    installVite(cwd);
    writeFileSync(
      join(cwd, "vite.config.mjs"),
      `
export default {
  plugins: [{
    name: "fixture-exit",
    configureServer(server) {
      server.middlewares.use("/fixture-exit", (_request, response) => {
        response.once("finish", () => process.exit(42));
        response.end("closing fixture");
      });
    },
  }],
};`,
    );
    const run = await approveAndLaunch(previews, id);
    await vi.waitFor(() => {
      expect(previews.api.vitePreviewStatus(id)).toMatchObject({
        id: run,
        phase: "ready",
      });
    }, startTimeout);

    const [baseUrl] = browser.load.mock.lastCall!;
    const url = new URL("fixture-exit", baseUrl).href;
    const reply = vi.fn<(result: HeaderDecision) => void>();
    browser.beforeHeaders.mock.lastCall![0](
      { url, resourceType: "xhr", id: 1, requestHeaders: {} },
      reply,
    );
    const response = await fetch(url, {
      headers: reply.mock.lastCall?.[0]?.requestHeaders,
      signal: AbortSignal.timeout(5_000),
    });
    expect(await response.text()).toBe("closing fixture");

    await vi.waitFor(() => {
      expect(previews.api.vitePreviewStatus(id)).toMatchObject({
        id: run,
        phase: "finished",
        failure: "exited",
      });
    }, exitTimeout);
    expect(browser.destroyed).toHaveBeenCalledOnce();
    expect(browser.closeConnections).toHaveBeenCalledOnce();
    expect(previews.active).toBe(false);
  },
);

it.runIf(process.platform === "linux").for([
  {
    description: "作業ツリー外のルート",
    config: 'export default { root: ".." };',
  },
  {
    description: "CORS を有効にするプラグイン",
    config: `export default { plugins: [{
    name: "fixture-cors",
    config() { return { server: { cors: true } }; },
  }] };`,
  },
])(
  "$description を設定している場合はプレビューを起動しない",
  { timeout: 15_000 },
  async ({ config }, context) => {
    const { id, cwd, previews } = await worktree(context);
    installVite(cwd);
    writeFileSync(join(cwd, "vite.config.mjs"), config);
    const run = await approveAndLaunch(previews, id);
    await vi.waitFor(() => {
      expect(previews.api.vitePreviewStatus(id)).toMatchObject({
        id: run,
        phase: "finished",
        failure: "startup",
      });
    }, exitTimeout);
    expect(browser.show).not.toHaveBeenCalled();
    expect(previews.active).toBe(false);
  },
);
