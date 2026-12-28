import { afterEach, expect, it, vi } from "vitest";
import { browserSignal } from "./browserSignal.ts";

afterEach(() => {
  vi.useRealTimers();
});

it("操作が完了する前に届いた通知も受け取り、期限を解除する", async () => {
  vi.useFakeTimers();
  const reply = browserSignal("変数の展開結果", 5000);
  reply.resolve();
  await reply.wait();
  expect(vi.getTimerCount()).toBe(0);
});

it("通知を待つ前の IPC エラーを原因とともに伝える", async () => {
  vi.useFakeTimers();
  const reply = browserSignal("宣言の解析結果", 5000);
  const error = Error("JDK が終了しました。");
  expect(() => reply.fail(error)).toThrow(error);
  await expect(reply.wait()).rejects.toMatchObject({
    message: expect.stringContaining("宣言の解析結果"),
    cause: error,
  });
  expect(vi.getTimerCount()).toBe(0);
});

it("通知が届かないときは待ち始めてから指定した期限で操作名を報告する", async () => {
  vi.useFakeTimers();
  const reply = browserSignal("履歴の取消要求", 9000);
  await vi.advanceTimersByTimeAsync(10000);
  const result = reply.wait();
  vi.advanceTimersByTime(8999);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(1);
  expect(vi.getTimerCount()).toBe(0);
  await expect(result).rejects.toThrow(
    "履歴の取消要求を 9000 ms 以内に確認できませんでした。",
  );
});
