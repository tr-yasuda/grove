import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { createServer } from "node:http";
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as processGroup from "../../platform/processGroup.ts";
import { expect, test, vi } from "vitest";
import { startTomcatProcess } from "./process.ts";

const { fork } = vi.hoisted(() => ({ fork: vi.fn() }));
vi.mock("node:child_process", async (load) => ({
  ...(await load<typeof import("node:child_process")>()),
  fork,
}));

const target = {
  cwd: "/worktree",
  worktree: "worktree",
  archive: { path: "sample.war", bytes: 400, digest: "digest" },
  java: { executable: "/jdk/bin/java", version: "21", identity: "jdk" },
  tomcatHome: "/tomcat",
  tomcatVersion: "10.1.63",
  libraries: [],
};

test("Java の出力が開いたままでも監視役が終了未確認を返すと停止の結果を受け取れる", async () => {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const monitor = Object.assign(new EventEmitter(), {
    stdout,
    stderr,
    connected: true,
    send: vi.fn(),
  });
  fork.mockReturnValue(monitor);
  const run = startTomcatProcess(target, "/repository", {
    launched: vi.fn(),
    deployed: vi.fn(),
    log: vi.fn(),
  });
  monitor.emit("message", {
    kind: "finished",
    error: "timeout",
    cleaned: false,
  });
  expect(await run.completion).toEqual({ error: "timeout", cleaned: false });
  expect(stdout.destroyed && stderr.destroyed).toBe(true);
});

test("片付けを報告する前に監視役が落ちてもログの EOF を待たずに失敗を返す", async () => {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const monitor = Object.assign(new EventEmitter(), {
    stdout,
    stderr,
    connected: true,
    send: vi.fn(),
  });
  fork.mockReturnValue(monitor);
  const run = startTomcatProcess(target, "/repository", {
    launched: vi.fn(),
    deployed: vi.fn(),
    log: vi.fn(),
  });
  monitor.emit("exit", 1, null);
  expect(await run.completion).toEqual({ error: "startup", cleaned: true });
  expect(stdout.destroyed && stderr.destroyed).toBe(true);
});

test("監視役が停止要求に応答しないときに終了を未確認として保ち、停止結果を返す", async () => {
  vi.useFakeTimers();
  try {
    const monitor = Object.assign(new EventEmitter(), {
      pid: 200,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      connected: true,
      send: vi.fn(),
      kill: vi.fn(),
    });
    fork.mockReturnValue(monitor);
    const run = startTomcatProcess(target, "/repository", {
      launched: vi.fn(),
      deployed: vi.fn(),
      log: vi.fn(),
    });
    run.stop();
    expect(monitor.send).toHaveBeenCalledWith("stop", expect.any(Function));
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await run.completion).toEqual({ cleaned: false });
    expect(monitor.kill).toHaveBeenCalledWith("SIGKILL");
    expect(await run.retryCleanup()).toBe(false);
    monitor.emit("exit", null, "SIGKILL");
    expect(await run.retryCleanup()).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

test("同じ要求を受け付けた結果だけを HTTP 応答として返し、受理記録を削除する", async () => {
  const stage = await mkdtemp(join(tmpdir(), "grove-tomcat-probe-fixture-"));
  const probes = join(stage, "probes");
  await mkdir(probes);
  const send = vi.fn();
  const monitor = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    connected: true,
    send,
  });
  fork.mockReturnValue(monitor);
  const log = vi.fn();
  const run = startTomcatProcess(target, "/repository", {
    launched: vi.fn(),
    deployed: vi.fn(),
    log,
  });
  const server = createServer((request, response) => {
    const proof = String(request.headers["x-grove-tomcat-probe"]);
    const requestKey = send.mock.calls[0][0].requestKey + ".";
    if (!proof.startsWith(requestKey)) {
      response.writeHead(500).end();
      return;
    }
    void writeFile(join(probes, proof.slice(requestKey.length)), "").then(
      () => response.writeHead(204).end(),
      () => response.writeHead(500).end(),
    );
  });
  try {
    expect(await run.probe(1, new AbortController().signal)).toEqual({
      kind: "unavailable",
    });
    monitor.emit("message", { kind: "staging", directory: stage });
    const bytes = Buffer.from("監視ログ");
    monitor.stderr.write(bytes.subarray(0, 1));
    monitor.stderr.write(bytes.subarray(1));
    expect(log).toHaveBeenLastCalledWith("監視ログ");
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string")
      throw Error("試験用ポートがありません。");
    expect(await run.probe(address.port, new AbortController().signal)).toEqual(
      { kind: "response", status: 204 },
    );
    expect(await readdir(probes)).toEqual([]);
  } finally {
    monitor.emit("message", { kind: "finished", cleaned: true });
    monitor.emit("close");
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(stage, { recursive: true, force: true });
  }
});

test("監視役の結果を失ったときは既知のグループが終了するまでコピーを残す", async () => {
  const stage = await mkdtemp(join(tmpdir(), "grove-tomcat-cleanup-fixture-"));
  const confirm = vi
    .spyOn(processGroup, "confirmProcessGroupExited")
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  const monitor = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    connected: true,
    send: vi.fn(),
  });
  fork.mockReturnValue(monitor);
  try {
    const run = startTomcatProcess(target, "/repository", {
      launched: vi.fn(),
      deployed: vi.fn(),
      log: vi.fn(),
    });
    monitor.emit("message", { kind: "staging", directory: stage });
    monitor.emit("message", { kind: "launched", pid: 201 });
    monitor.emit("exit");
    expect(await run.completion).toEqual({ error: "startup", cleaned: false });
    await expect(access(stage)).resolves.toBeUndefined();
    expect(await run.retryCleanup()).toBe(true);
    await expect(access(stage)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    confirm.mockRestore();
    await rm(stage, { recursive: true, force: true });
  }
});

test("停止期限の直前に監視役が終了したらログを回収して片付けを確認する", async () => {
  vi.useFakeTimers();
  try {
    const monitor = Object.assign(new EventEmitter(), {
      pid: 202,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      connected: true,
      send: vi.fn(),
      kill: vi.fn(),
    });
    fork.mockReturnValue(monitor);
    const run = startTomcatProcess(target, "/repository", {
      launched: vi.fn(),
      deployed: vi.fn(),
      log: vi.fn(),
    });
    run.stop();
    await vi.advanceTimersByTimeAsync(7_999);
    monitor.emit("exit", 0, null);
    await vi.advanceTimersByTimeAsync(250);
    expect(await run.completion).toEqual({ error: "startup", cleaned: true });
    expect(monitor.kill).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
