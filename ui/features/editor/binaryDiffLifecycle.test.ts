import { beforeEach, expect, test, vi } from "vitest";
import { indexInWorker } from "./binaryDiff.ts";

const worker = vi.hoisted(() => ({
  onerror: () => {},
  onmessageerror: () => {},
  postMessage: vi.fn(),
  terminate: vi.fn(),
}));

vi.mock("./binaryDiff.worker.ts?worker", () => ({
  default: class {
    constructor() {
      return worker;
    }
  },
}));

beforeEach(() => vi.resetAllMocks());

test("比較を取り消すと Worker が解放され、取り消し済みの比較は送信されない", async () => {
  const controller = new AbortController();
  const bytes = Uint8Array.of(0);
  const result = indexInWorker(bytes, bytes, controller.signal);
  controller.abort();

  expect(worker.terminate).toHaveBeenCalledOnce();
  await expect(result).rejects.toBe(controller.signal.reason);
  await expect(indexInWorker(bytes, bytes, controller.signal)).rejects.toBe(
    controller.signal.reason,
  );
  expect(worker.postMessage).toHaveBeenCalledOnce();
});

test("応答がない比較を期限で止め、次の比較を開始できる", async () => {
  vi.useFakeTimers();
  try {
    const bytes = Uint8Array.of(0);
    const result = indexInWorker(bytes, bytes, new AbortController().signal);
    const failure = result.catch((error: unknown) => error);
    await vi.runOnlyPendingTimersAsync();

    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(await failure).toBeInstanceOf(Error);

    const controller = new AbortController();
    const retry = indexInWorker(bytes, bytes, controller.signal);
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
    controller.abort();
    await expect(retry).rejects.toBe(controller.signal.reason);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test.each(["onerror", "onmessageerror", "postMessage"] as const)(
  "Worker の %s による失敗で、期限まで待たずに解放される",
  async (source) => {
    const bytes = Uint8Array.of(0);
    if (source === "postMessage")
      worker.postMessage.mockImplementationOnce(() => {
        throw Error("読み込みに失敗しました。");
      });
    const result = indexInWorker(bytes, bytes, new AbortController().signal);
    const failure = result.catch((error: unknown) => error);
    if (source !== "postMessage") worker[source]();

    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(await failure).toBeInstanceOf(Error);
  },
);
