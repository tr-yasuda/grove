import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { listenLoopback } from "./fixtures/loopbackServer.ts";
import { installVite } from "./fixtures/vitePreviewInstallation.ts";
import { waitWithin } from "./fixtures/waitWithin.ts";

const LINUX_ONLY = process.platform !== "linux";
const TIMEOUT_MS = 12_000;
const WAIT_TIMEOUT_MS = 4_000;
type ProcessIdentity = { pid: number; group: number; started: number };

function processState(pid: number) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(") ") + 2).split(" ");
    if (fields[0] && fields[0] !== "Z")
      return { group: Number(fields[2]), started: Number(fields[19]) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

function fixtureStillRunning(process: ProcessIdentity) {
  const current = processState(process.pid);
  return (
    current?.started === process.started && current.group === process.group
  );
}

async function until<T>(
  message: string,
  check: () => T | undefined,
  signal: AbortSignal,
) {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  for (;;) {
    const result = check();
    if (result !== undefined) return result;
    if (Date.now() > deadline) throw Error(message);
    await delay(20, undefined, { signal });
  }
}

function fixture(
  t: TestContext,
  configuration: string,
  options: { nodeShim?: boolean; manifestPipe?: boolean } = {},
) {
  const cwd = mkdtempSync(join(tmpdir(), "grove-vite-processes-"));
  const marker = join(cwd, "fixture-pids.json");
  installVite(cwd);
  if (options.manifestPipe) {
    const manifest = join(cwd, "node_modules", "vite", "package.json");
    rmSync(manifest);
    execFileSync("mkfifo", [manifest]);
  }
  const env = { ...process.env };
  if (options.nodeShim) {
    const bin = join(cwd, "fixture-bin");
    mkdirSync(bin);
    writeFileSync(join(cwd, ".node-version"), "unapproved-runtime");
    const executable = process.execPath.replaceAll("'", "'\"'\"'");
    writeFileSync(
      join(bin, "node"),
      `#!/bin/sh
if [ -f .node-version ]; then exit 42; fi
exec '${executable}' "$@"
`,
      { mode: 0o700 },
    );
    env.PATH = bin + delimiter + env.PATH;
  }
  writeFileSync(join(cwd, "index.html"), "<h1>Vite fixture</h1>");
  writeFileSync(
    join(cwd, "vite.config.mjs"),
    `
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
function identity(pid) {
  const stat = readFileSync("/proc/" + pid + "/stat", "utf8");
  const fields = stat.slice(stat.lastIndexOf(") ") + 2).split(" ");
  return { pid, group: Number(fields[2]), started: Number(fields[19]) };
}
function block() {
  const command = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  writeFileSync("fixture-pids.json", JSON.stringify([identity(process.pid), identity(command.pid)]));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
}
${configuration}`,
  );
  const owner = fork(
    join(import.meta.dirname, "fixtures/vitePreviewOwner.ts"),
    [],
    {
      cwd,
      env,
      execArgv: [],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    },
  );
  const ownerExited = once(owner, "exit");
  void ownerExited.catch(() => undefined);
  function processes(): [ProcessIdentity, ProcessIdentity] | undefined {
    try {
      const values: unknown = JSON.parse(readFileSync(marker, "utf8"));
      if (
        !Array.isArray(values) ||
        values.length !== 2 ||
        !values.every(
          (entry) =>
            entry &&
            Number.isInteger(entry.pid) &&
            entry.pid > 1 &&
            Number.isInteger(entry.group) &&
            entry.group > 1 &&
            Number.isInteger(entry.started) &&
            entry.started > 0,
        )
      )
        return;
      return [values[0], values[1]];
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== "ENOENT" &&
        !(error instanceof SyntaxError)
      )
        throw error;
    }
  }
  t.after(async () => {
    try {
      for (const fixtureProcess of processes() ?? []) {
        if (!fixtureStillRunning(fixtureProcess)) continue;
        try {
          process.kill(-fixtureProcess.group, "SIGKILL");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
      }
    } finally {
      try {
        if (owner.exitCode === null && owner.signalCode === null) {
          owner.kill("SIGKILL");
          await waitWithin(
            ownerExited,
            WAIT_TIMEOUT_MS,
            "Vite の試験用プロセスを終了できませんでした。",
          );
        }
      } finally {
        if (owner.connected) owner.disconnect();
        owner.unref();
        rmSync(cwd, { recursive: true, force: true });
      }
    }
  });
  return { cwd, owner, ownerExited, processes };
}

function ownerMessage(owner: ReturnType<typeof fork>, signal: AbortSignal) {
  return once(owner, "message", {
    signal: AbortSignal.any([signal, AbortSignal.timeout(WAIT_TIMEOUT_MS)]),
  });
}

async function startedPreview(
  owner: ReturnType<typeof fork>,
  signal: AbortSignal,
) {
  const [endpoint]: unknown[] = await ownerMessage(owner, signal);
  assert(
    endpoint &&
      typeof endpoint === "object" &&
      "origin" in endpoint &&
      typeof endpoint.origin === "string" &&
      "browserKey" in endpoint &&
      typeof endpoint.browserKey === "string",
  );
  return { origin: endpoint.origin, browserKey: endpoint.browserKey };
}

test(
  "Grove が強制終了すると同期処理で止まっていた Vite と同じプロセスグループのコマンドが終了する",
  {
    skip: LINUX_ONLY,
    timeout: TIMEOUT_MS,
  },
  async (t) => {
    const { owner, ownerExited, processes } = fixture(
      t,
      "block(); export default {};",
    );
    const [vite, command] = await until(
      "設定の同期処理に到達しませんでした。",
      processes,
      t.signal,
    );
    assert(fixtureStillRunning(vite));
    assert(fixtureStillRunning(command));
    owner.kill("SIGKILL");
    assert.deepEqual(
      await waitWithin(
        ownerExited,
        WAIT_TIMEOUT_MS,
        "強制終了した Grove の終了通知が届きませんでした。",
        t.signal,
      ),
      [null, "SIGKILL"],
    );
    await until(
      "Grove 本体の強制終了後に Vite またはコマンドが残っています。",
      () =>
        !fixtureStillRunning(vite) && !fixtureStillRunning(command)
          ? true
          : undefined,
      t.signal,
    );
  },
);

test(
  "Vite がソケットを受け取れない状態で停止しても待受ポートが解放される",
  {
    skip: LINUX_ONLY,
    timeout: TIMEOUT_MS,
  },
  async (t) => {
    const { owner, processes } = fixture(
      t,
      `export default { plugins: [{
    name: "block-preview-fixture",
    configureServer(server) {
      server.middlewares.use("/block", (_request, _response) => block());
    },
  }] };`,
      { nodeShim: true },
    );
    const endpoint = await startedPreview(owner, t.signal);
    const url = new URL(endpoint.origin);
    const cancelNetwork = new AbortController();
    const queued: Socket[] = [];
    function stopNetwork() {
      cancelNetwork.abort();
      queued.forEach((socket) => socket.destroy());
    }

    t.signal.addEventListener("abort", stopNetwork, { once: true });
    try {
      t.signal.throwIfAborted();
      const request = fetch(new URL("/block", url), {
        headers: { "X-Grove-Preview-Key": endpoint.browserKey },
        signal: cancelNetwork.signal,
      }).catch(() => undefined);
      await until(
        "Vite の HTTP 処理が同期処理に入りませんでした。",
        processes,
        cancelNetwork.signal,
      );
      for (let index = 0; index < 4; index++) {
        queued.push(connect(Number(url.port), url.hostname));
      }
      const connected = queued.map((socket) =>
        once(socket, "connect", { signal: cancelNetwork.signal }),
      );
      const closed = queued.map(
        (socket) =>
          new Promise<void>((resolve) => {
            socket.on("error", () => undefined);
            socket.once("close", () => resolve());
            socket.resume();
          }),
      );
      await waitWithin(
        Promise.all(connected),
        WAIT_TIMEOUT_MS,
        "停止前の Vite に TCP 接続できませんでした。",
        cancelNetwork.signal,
      );
      await delay(50, undefined, { signal: cancelNetwork.signal });
      const stopped = ownerMessage(owner, cancelNetwork.signal);
      owner.send("stop");
      const [stoppedMessage] = await stopped;
      assert.equal(stoppedMessage, "stopped");
      await Promise.all([
        waitWithin(
          request,
          WAIT_TIMEOUT_MS,
          "Vite 停止後に HTTP 要求が終了しませんでした。",
          cancelNetwork.signal,
        ),
        waitWithin(
          Promise.all(closed),
          WAIT_TIMEOUT_MS,
          "Vite 停止後に TCP 接続が閉じられませんでした。",
          cancelNetwork.signal,
        ),
      ]);
      await using replacement = await listenLoopback(
        createServer((socket) => socket.destroy()),
        {
          host: url.hostname,
          port: Number(url.port),
          timeoutMs: WAIT_TIMEOUT_MS,
          description: "Vite 停止後にポートを使う TCP サーバー",
          signal: cancelNetwork.signal,
        },
      );
      assert.equal(replacement.port, Number(url.port));
    } finally {
      t.signal.removeEventListener("abort", stopNetwork);
      stopNetwork();
    }
  },
);

test(
  "Vite の package.json が名前付きパイプでも起動確認を待たせない",
  {
    skip: LINUX_ONLY,
    timeout: TIMEOUT_MS,
  },
  async (t) => {
    const { owner } = fixture(t, "export default {};", { manifestPipe: true });
    const [reply] = await ownerMessage(owner, t.signal);
    assert.equal(reply, "target-rejected");
  },
);

test(
  "Vite の起動後フックがプロキシを追加しようとすると配信を開始しない",
  {
    skip: LINUX_ONLY,
    timeout: TIMEOUT_MS,
  },
  async (t) => {
    const { owner } = fixture(
      t,
      `export default { plugins: [{
    name: "late-proxy-fixture",
    configureServer(server) {
      server.config.server.proxy = {"/api": "http://127.0.0.1:1"};
    },
  }] };`,
    );
    const [reply] = await ownerMessage(owner, t.signal);
    assert.equal(reply, "startup-failed");
  },
);

test(
  "プレビュー中の Vite の再起動で設定が読み直されず、保存後も表示を続けられる",
  {
    skip: LINUX_ONLY,
    timeout: TIMEOUT_MS,
  },
  async (t) => {
    const { cwd, owner } = fixture(
      t,
      `let configured = false;
export default { plugins: [{
  name: "restart-preview-fixture",
  configureServer(server) {
    if (configured) writeFileSync("fixture-restarted", "true");
    configured = true;
    server.middlewares.use("/restart", (_request, response) => {
      server.config.inlineConfig.server.proxy = {"/api": "http://127.0.0.1:1"};
      void server.restart()
        .then(() => server.restart(true))
        .then(() => response.end("ready"));
    });
  },
}] };`,
    );
    const { origin, browserKey } = await startedPreview(owner, t.signal);
    const options = {
      headers: { "X-Grove-Preview-Key": browserKey },
      signal: AbortSignal.any([t.signal, AbortSignal.timeout(WAIT_TIMEOUT_MS)]),
    };
    const restarted = await fetch(new URL("/restart", origin), options);
    assert.equal(await restarted.text(), "ready");
    assert.equal(existsSync(join(cwd, "fixture-restarted")), false);
    writeFileSync(join(cwd, "index.html"), "<h1>保存したプレビュー</h1>");
    assert.match(
      await (await fetch(origin, options)).text(),
      /保存したプレビュー/,
    );
    const stopped = ownerMessage(owner, t.signal);
    owner.send("stop");
    assert.equal((await stopped)[0], "stopped");
  },
);
