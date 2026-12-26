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
import { ownsLocalInspector } from "../src/platform/inspectorOwner.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const filename = "src/実行 sample.mjs";

async function setup(context: TestContext, source: string) {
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
  await writeFile(join(repository, filename), source);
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
});

test("Node.js の起動名と引数を保ち、親から preload 環境変数を引き継がない", async (context) => {
  const { api, id, cwd, version, temporary } = await setup(
    context,
    "console.log(JSON.stringify([process.env.NODE_OPTIONS, process.env.NODE_PATH, process.env.LD_PRELOAD]));\n",
  );
  const bin = join(temporary, "bin");
  await mkdir(bin);
  const shim = join(bin, "runtime-shim");
  const node = "'" + process.execPath.replaceAll("'", "'\"'\"'") + "'";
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
