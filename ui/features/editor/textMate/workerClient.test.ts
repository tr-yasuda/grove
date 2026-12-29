import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { textMateBundle } from "../../../../test/fixtures/textMate.ts";
import {
  TEXT_MATE_WORKER_TIMEOUT_MS,
  type TextMateResult,
} from "./protocol.ts";
import { requestTextMate } from "./workerClient.ts";

const current = vi.hoisted(() => ({
  onmessage: (_event: { data: TextMateResult }) => {},
  onerror: () => {},
  onmessageerror: () => {},
  postMessage: vi.fn(),
  terminate: vi.fn(),
}));
vi.mock("./textMate.worker.ts?worker", () => ({
  default: class {
    constructor() {
      return current;
    }
  },
}));

const request = { kind: "inspect", bundle: textMateBundle } as const;
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
});
afterEach(() => {
  vi.useRealTimers();
});

test("文法の検査結果を受け取ったら Worker を止める", async () => {
  const result = requestTextMate(request, new AbortController().signal);
  const reply = {
    kind: "bindings",
    bindings: [{ suffix: ".ml", scope: "source.ml" }],
  } as const;
  current.onmessage({ data: { ...reply, bindings: [...reply.bindings] } });
  await expect(result).resolves.toEqual(reply);
  expect(current.postMessage).toHaveBeenCalledWith(request);
  expect(current.terminate).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

test("応答しない正規表現の Worker を外から停止する", async () => {
  const result = requestTextMate(request, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(TEXT_MATE_WORKER_TIMEOUT_MS);
  await expect(result).resolves.toEqual({
    kind: "unavailable",
    reason: "timeout",
  });
  expect(current.terminate).toHaveBeenCalledOnce();
});

test("解析中に設定や文書が変わったら Worker を停止する", async () => {
  const controller = new AbortController();
  const result = requestTextMate(request, controller.signal);
  controller.abort();
  await expect(result).resolves.toEqual({ kind: "unavailable" });
  expect(current.terminate).toHaveBeenCalledOnce();
  await expect(requestTextMate(request, controller.signal)).resolves.toEqual({
    kind: "unavailable",
  });
  expect(current.postMessage).toHaveBeenCalledOnce();
});

test("Worker が開始後にエラーになれば応答を待たずに終了する", async () => {
  const result = requestTextMate(request, new AbortController().signal);
  current.onerror();
  await expect(result).resolves.toEqual({ kind: "unavailable" });
  expect(current.terminate).toHaveBeenCalledOnce();
});
