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
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { installVite } from "./fixtures/vitePreviewInstallation.ts";

const LINUX_ONLY = process.platform !== "linux";
const TIMEOUT_MS = 12_000;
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

async function until<T>(message: string, check: () => T | undefined) {
  const deadline = Date.now() + 4_000;
  for (;;) {
    const result = check();
    if (result !== undefined) return result;
    if (Date.now() > deadline) throw Error(message);
    await delay(20);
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
    for (const fixtureProcess of processes() ?? []) {
      if (!fixtureStillRunning(fixtureProcess)) continue;
      try {
        process.kill(-fixtureProcess.group, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    }
    if (owner.exitCode === null && owner.signalCode === null)
      owner.kill("SIGKILL");
    await ownerExited;
    rmSync(cwd, { recursive: true, force: true });
  });
  return { cwd, owner, ownerExited, processes };
}

async function startedPreview(owner: ReturnType<typeof fork>) {
  const [endpoint]: unknown[] = await once(owner, "message", {
    signal: AbortSignal.timeout(4_000),
  });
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
    );
    assert(fixtureStillRunning(vite));
    assert(fixtureStillRunning(command));
    owner.kill("SIGKILL");
    assert.deepEqual(await ownerExited, [null, "SIGKILL"]);
    await until(
      "Grove 本体の強制終了後に Vite またはコマンドが残っています。",
      () =>
        !fixtureStillRunning(vite) && !fixtureStillRunning(command)
          ? true
          : undefined,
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
    const endpoint = await startedPreview(owner);
    const url = new URL(endpoint.origin);
    const request = fetch(new URL("/block", url), {
      headers: { "X-Grove-Preview-Key": endpoint.browserKey },
    }).catch(() => undefined);
    await until("Vite の HTTP 処理が同期処理に入りませんでした。", processes);
    const queued = Array.from({ length: 4 }, () =>
      connect(Number(url.port), url.hostname),
    );
    t.after(() => queued.forEach((socket) => socket.destroy()));
    const connected = queued.map((socket) => once(socket, "connect"));
    const closed = queued.map(
      (socket) =>
        new Promise<void>((resolve) => {
          socket.on("error", () => undefined);
          socket.once("close", () => resolve());
          socket.resume();
        }),
    );
    await Promise.all(connected);
    await delay(50);
    const stopped = once(owner, "message", {
      signal: AbortSignal.timeout(4_000),
    });
    owner.send("stop");
    const [stoppedMessage] = await stopped;
    assert.equal(stoppedMessage, "stopped");
    await Promise.all([request, ...closed]);
    const replacement = createServer();
    replacement.listen(Number(url.port), url.hostname);
    await once(replacement, "listening");
    await new Promise<void>((resolve) => replacement.close(() => resolve()));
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
    const [reply] = await once(owner, "message", {
      signal: AbortSignal.timeout(4_000),
    });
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
    const [reply] = await once(owner, "message", {
      signal: AbortSignal.timeout(4_000),
    });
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
    const { origin, browserKey } = await startedPreview(owner);
    const options = {
      headers: { "X-Grove-Preview-Key": browserKey },
      signal: AbortSignal.timeout(4_000),
    };
    const restarted = await fetch(new URL("/restart", origin), options);
    assert.equal(await restarted.text(), "ready");
    assert.equal(existsSync(join(cwd, "fixture-restarted")), false);
    writeFileSync(join(cwd, "index.html"), "<h1>保存したプレビュー</h1>");
    assert.match(
      await (await fetch(origin, options)).text(),
      /保存したプレビュー/,
    );
    const stopped = once(owner, "message", {
      signal: AbortSignal.timeout(4_000),
    });
    owner.send("stop");
    assert.equal((await stopped)[0], "stopped");
  },
);
