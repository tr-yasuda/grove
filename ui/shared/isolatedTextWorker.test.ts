// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import {
  runIsolatedTextWorker,
  type WorkerFailure,
} from "./isolatedTextWorker.ts";

const request = {
  source: "fixture",
  validate: false as const,
  input: { value: "fixture input" },
};
const errorMessage = (failure: WorkerFailure) => failure;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function openWorker() {
  const control = new AbortController();
  const result = runIsolatedTextWorker(request, control.signal, errorMessage);
  const frame = document.querySelector("iframe");
  if (!frame?.contentWindow) throw Error("隔離フレームがありません。");
  const sandboxWindow: {
    postMessage(
      message: unknown,
      targetOrigin: string,
      transfer: Transferable[],
    ): void;
  } = frame.contentWindow;
  return { control, result, frame, sandboxWindow };
}

test.each([
  { reply: "text", expected: { value: "text" } },
  { reply: false, expected: { error: "limit" } },
  { reply: { value: "untrusted" }, expected: { error: "failed" } },
])(
  "隔離フレームの応答が文字列なら返し、それ以外は失敗を返す ($expected)",
  async ({ reply, expected }) => {
    const { result, frame, sandboxWindow } = openWorker();
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("src")).toBe("./plugin.html");
    const transfer = vi
      .spyOn(sandboxWindow, "postMessage")
      .mockImplementation(() => {});
    frame.dispatchEvent(new Event("load"));
    const [sent, origin, ports] = transfer.mock.calls[0];
    expect(sent).toEqual(request);
    expect(origin).toBe("*");
    const port = ports[0];
    if (!(port instanceof MessagePort))
      throw Error("応答用ポートがありません。");
    port.postMessage(reply);
    port.close();
    expect(
      await result.then(
        (value) => ({ value }),
        (error: unknown) => ({
          error: error instanceof Error ? error.message : error,
        }),
      ),
    ).toEqual(expected);
    expect(frame.isConnected).toBe(false);
  },
);

test("中止済みの計算ではフレームを作らず、実行中の中止ではフレームを閉じる", async () => {
  await expect(
    runIsolatedTextWorker(request, AbortSignal.abort(), errorMessage),
  ).rejects.toThrow("failed");
  expect(document.querySelector("iframe")).toBeNull();
  const { control, result, frame } = openWorker();
  control.abort();
  await expect(result).rejects.toThrow("failed");
  expect(frame.isConnected).toBe(false);
});

test("5秒で応答がないとフレームを閉じる", async () => {
  vi.useFakeTimers();
  const { result, frame } = openWorker();
  const timedOut = result.catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(4_999);
  expect(frame.isConnected).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(await timedOut).toMatchObject({ message: "timeout" });
  expect(frame.isConnected).toBe(false);
});

test("タイマーの実行前に期限後の応答を受信しても結果を返さない", async () => {
  const elapsed = vi.spyOn(performance, "now").mockReturnValue(100);
  const { result, frame, sandboxWindow } = openWorker();
  const transfer = vi
    .spyOn(sandboxWindow, "postMessage")
    .mockImplementation((_request, _origin, ports) => {
      const port = ports[0];
      if (!(port instanceof MessagePort))
        throw Error("応答用ポートがありません。");
      elapsed.mockReturnValue(5_101);
      port.postMessage("期限後の結果");
    });
  frame.dispatchEvent(new Event("load"));
  await expect(result).rejects.toThrow("timeout");
  expect(frame.isConnected).toBe(false);
  frame.dispatchEvent(new Event("load"));
  expect(transfer).toHaveBeenCalledOnce();
});

test("期限後にフレームを読み込めても計算を起動しない", async () => {
  const elapsed = vi.spyOn(performance, "now").mockReturnValue(100);
  const { control, result, frame, sandboxWindow } = openWorker();
  const transfer = vi
    .spyOn(sandboxWindow, "postMessage")
    .mockImplementation(() => {});
  const outcome = result.catch((error: unknown) => error);
  elapsed.mockReturnValue(5_100);
  frame.dispatchEvent(new Event("load"));
  try {
    expect(transfer).not.toHaveBeenCalled();
    expect(frame.isConnected).toBe(false);
  } finally {
    control.abort();
  }
  expect(await outcome).toMatchObject({ message: "timeout" });
});
