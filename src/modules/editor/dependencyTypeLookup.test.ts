import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { lookupDependencyType } from "./dependencyTypeLookup.ts";
import { runBoundedLookup } from "./boundedLookup.ts";

const { Worker } = vi.hoisted(() => ({ Worker: vi.fn() }));
vi.mock("node:worker_threads", () => ({ Worker }));

const lookup = {
  root: "/worktree",
  path: "main.mts",
  request: { source: 'import "widget";', offset: 10 },
};

afterEach(() => {
  vi.useRealTimers();
  Worker.mockReset();
});

function controllableWorker() {
  const worker = Object.assign(new EventEmitter(), {
    terminate: vi.fn().mockResolvedValue(1),
  });
  Worker.mockImplementation(function () {
    return worker;
  });
  return worker;
}

it("検索が時間切れならワーカーを停止し、遅い応答を出さない", async () => {
  vi.useFakeTimers();
  const worker = controllableWorker();
  worker.terminate.mockRejectedValueOnce(new Error("すでに終了"));
  const response = lookupDependencyType(lookup);
  await vi.runAllTimersAsync();
  worker.emit("message", { status: "selection" });
  expect(await response).toEqual({ status: "timeout" });
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it.each(["error", "exit"] as const)(
  "ワーカーが応答せず %s で終了したときは読み取り失敗を返す",
  async (event) => {
    vi.useFakeTimers();
    const worker = controllableWorker();
    const response = lookupDependencyType(lookup);
    worker.emit(event, new Error("依存型のワーカーが終了"));
    expect(await response).toEqual({ status: "unreadable" });
    expect(vi.getTimerCount()).toBe(0);
    expect(worker.terminate).not.toHaveBeenCalled();
  },
);

it("ワーカーを起動できないときも呼び出しを解決する", async () => {
  Worker.mockImplementation(function () {
    throw new Error("OS が起動を拒否");
  });
  expect(await lookupDependencyType(lookup)).toEqual({ status: "unreadable" });
});

it("エディターが要求を取り消したら解析ワーカーを停止する", async () => {
  vi.useFakeTimers();
  const worker = controllableWorker();
  const controller = new AbortController();
  const response = runBoundedLookup(
    new URL("./dependencyTypeWorker.ts", import.meta.url),
    lookup,
    5_000,
    controller.signal,
  );
  controller.abort();
  worker.emit("message", { status: "found" });
  expect(await response).toEqual({ status: "unreadable" });
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
