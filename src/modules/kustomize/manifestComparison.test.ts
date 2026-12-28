import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { compareRenderedKustomizations } from "./manifestComparison.ts";

const { Worker } = vi.hoisted(() => ({ Worker: vi.fn() }));
vi.mock("node:worker_threads", () => ({ Worker }));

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

const before = Buffer.from("before");
const after = Buffer.from("after");
const emptyComparison = { kind: "compared", changes: [] };

it("両版の解析をワーカーへ渡し、差分だけをワーカー終了後に受け取る", async () => {
  const worker = controllableWorker();
  let returned = false;
  const comparison = compareRenderedKustomizations(
    before,
    after,
    new AbortController().signal,
  ).then((result) => {
    returned = true;
    return result;
  });
  expect(Worker).toHaveBeenCalledWith(expect.any(URL), {
    workerData: { before, after },
  });
  worker.emit("message", emptyComparison);
  await Promise.resolve();
  expect(returned).toBe(false);
  worker.emit("exit", 0);
  expect(await comparison).toEqual(emptyComparison);
});

it.each([
  ["abort", "cancelled"],
  ["time", "comparisonTimedOut"],
] as const)(
  "中止か時間切れなら遅い比較結果を返さずワーカーの終了を待つ (%s)",
  async (reason, kind) => {
    vi.useFakeTimers();
    const worker = controllableWorker();
    worker.terminate.mockRejectedValueOnce(
      Error("The worker is already stopping"),
    );
    const abort = new AbortController();
    const comparison = compareRenderedKustomizations(
      before,
      after,
      abort.signal,
    );
    if (reason === "abort") abort.abort();
    else await vi.advanceTimersByTimeAsync(8_000);
    expect(worker.terminate).toHaveBeenCalledOnce();
    worker.emit("message", emptyComparison);
    worker.emit("exit", 1);
    expect(await comparison).toEqual({ kind });
    expect(vi.getTimerCount()).toBe(0);
  },
);

it.each(["error", "exit"] as const)(
  "ワーカーが応答前に終了したら解析を完了できないと返す (%s)",
  async (event) => {
    const worker = controllableWorker();
    const comparison = compareRenderedKustomizations(
      before,
      after,
      new AbortController().signal,
    );
    if (event === "error")
      worker.emit("error", Error("synthetic hidden diagnostic"));
    worker.emit("exit", 1);
    expect(await comparison).toEqual({ kind: "comparisonUnavailable" });
  },
);

it("既に中止された要求から比較用ワーカーを起動しない", async () => {
  expect(
    await compareRenderedKustomizations(before, after, AbortSignal.abort()),
  ).toEqual({ kind: "cancelled" });
  expect(Worker).not.toHaveBeenCalled();
});

it("ワーカーを起動できなくても呼び出しに失敗を返す", async () => {
  Worker.mockImplementation(() => {
    throw Error("No worker slot");
  });
  expect(
    await compareRenderedKustomizations(
      before,
      after,
      new AbortController().signal,
    ),
  ).toEqual({ kind: "comparisonUnavailable" });
});
