import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { runPrettierProcess, type PrettierRequest } from "./prettierProcess.ts";

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", async (load) => ({
  ...(await load<typeof import("node:child_process")>()),
  spawn,
}));

const cwd = "/worktree";
const request: PrettierRequest = {
  entry: "/worktree/node_modules/prettier/index.cjs",
  version: "3.2.0",
  filename: "/worktree/example.js",
  configPaths: [],
  ignorePaths: [],
  source: "const example={value:1};\n",
  endOfLine: "lf",
};

const workerPid = 2_000_000_000;

function mockWorker({ pid }: { pid?: number } = { pid: workerPid }) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const result = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    pid,
    exitCode: null as number | null,
    stdin,
    stdout,
    stderr,
    stdio: [stdin, stdout, stderr, result],
    kill: vi.fn(),
  });
  spawn.mockReturnValue(child);
  return { child, stdin, stdout, stderr, result };
}

const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
function usePlatform(platform: NodeJS.Platform) {
  Object.defineProperty(process, "platform", {
    ...originalPlatform,
    value: platform,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(process, "kill").mockReturnValue(true);
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  spawn.mockReset();
  Object.defineProperty(process, "platform", originalPlatform);
});

test("起動前に取り消された整形はプロセスを作らない", async () => {
  await expect(
    runPrettierProcess(cwd, request, AbortSignal.abort()),
  ).resolves.toEqual({
    kind: "cancelled",
  });
  expect(spawn).not.toHaveBeenCalled();
});

test("整形ワーカーが終了すると出力が閉じる前に子プロセスのグループを停止する", async () => {
  usePlatform("linux");
  const { child, result } = mockWorker();
  const signalGroup = vi.mocked(process.kill);
  const reply = runPrettierProcess(cwd, request, new AbortController().signal);
  const preview = {
    kind: "formatted",
    text: "const example = { value: 1 };\n",
  };
  result.write(JSON.stringify(preview));

  child.emit("exit", 0);

  expect(signalGroup).toHaveBeenCalledWith(-workerPid, "SIGKILL");
  child.emit("close", 0);
  await expect(reply).resolves.toEqual(preview);
});

test("Windows では取り消したワーカーを停止し、終了済みのワーカーに停止を送らない", async () => {
  usePlatform("win32");
  const controller = new AbortController();
  const { child: active } = mockWorker();
  const pending = runPrettierProcess(cwd, request, controller.signal);

  controller.abort();

  expect(active.kill).toHaveBeenCalledWith("SIGKILL");
  active.emit("close", null);
  await expect(pending).resolves.toEqual({ kind: "cancelled" });

  const { child: completed, result } = mockWorker();
  const done = runPrettierProcess(cwd, request, new AbortController().signal);
  result.write('{"kind":"ignored"}');
  completed.exitCode = 0;
  completed.emit("exit", 0);
  completed.emit("close", 0);
  expect(completed.kill).not.toHaveBeenCalled();
  await expect(done).resolves.toEqual({ kind: "ignored" });
});

test("整形の制限時間を過ぎるとワーカーを停止してタイムアウトを返す", async () => {
  usePlatform("linux");
  const { child, stdin, stdout, stderr, result } = mockWorker();
  const signalGroup = vi.mocked(process.kill);
  const pending = runPrettierProcess(
    cwd,
    request,
    new AbortController().signal,
  );
  await vi.advanceTimersByTimeAsync(14_999);
  expect(signalGroup).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(1);
  expect(signalGroup).toHaveBeenCalledWith(-workerPid, "SIGKILL");
  expect(
    [stdin, stdout, stderr, result].every((stream) => stream.destroyed),
  ).toBe(true);
  child.emit("close", null);
  await expect(pending).resolves.toEqual({ kind: "timeout" });
});

test.each([
  { code: "EPIPE", stopsBeforeExit: false },
  { code: "EIO", stopsBeforeExit: true },
])(
  "ワーカーの入力が $code で閉じた場合の停止と結果を区別する",
  async ({ code, stopsBeforeExit }) => {
    usePlatform("linux");
    const { child, stdin } = mockWorker();
    const signalGroup = vi.mocked(process.kill);
    const pending = runPrettierProcess(
      cwd,
      request,
      new AbortController().signal,
    );

    stdin.emit("error", Object.assign(new Error(code), { code }));

    expect(signalGroup).toHaveBeenCalledTimes(stopsBeforeExit ? 1 : 0);
    child.emit("exit", 1);
    child.emit("close", 1);
    await expect(pending).resolves.toEqual({ kind: "failed" });
  },
);

test("子プロセスを起動できなければパイプを閉じ、整形の失敗を返す", async () => {
  const { child, stdin, stdout, stderr, result } = mockWorker({});
  const pending = runPrettierProcess(
    cwd,
    request,
    new AbortController().signal,
  );
  child.emit("error", Object.assign(new Error("spawn"), { code: "ENOENT" }));
  expect([stdin, stdout, stderr, result].every((pipe) => pipe.destroyed)).toBe(
    true,
  );
  child.emit("close", null);
  await expect(pending).resolves.toEqual({ kind: "failed" });
});
