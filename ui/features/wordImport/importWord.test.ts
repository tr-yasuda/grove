import { afterEach, expect, it, vi } from "vitest";
import { importWord } from "./importWord.ts";
const worker = vi.hoisted(() => ({ stop: vi.fn(), post: vi.fn() }));
vi.mock("./wordImport.worker.ts?worker", () => ({
  default: class {
    terminate = worker.stop;
    postMessage = worker.post;
  },
}));
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});
const file = new File(["docx"], "報告.docx");
it("入力が8MiBを超えると Worker に送らない", async () => {
  worker.post.mockImplementation(() => {
    throw Error("上限超過の本文を送信しました");
  });
  await expect(
    importWord(
      new File([new Uint8Array(8 * 1024 * 1024 + 1)], "big.docx"),
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: "size" });
  expect(worker.post).not.toHaveBeenCalled();
});
it("ダイアログを閉じたら変換も止め、古い応答を反映しない", async () => {
  const abort = new AbortController();
  const pending = importWord(file, abort.signal);
  abort.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(worker.stop).toHaveBeenCalledOnce();
  await expect(importWord(file, abort.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(worker.post).toHaveBeenCalledOnce();
});
it("応答のない変換を30秒で終了する", async () => {
  vi.useFakeTimers();
  const pending = importWord(file, new AbortController().signal);
  const completion = Promise.race([
    pending,
    new Promise((resolve) => setTimeout(resolve, 30_001)),
  ]);
  await Promise.all([
    expect(completion).rejects.toMatchObject({ code: "timeout" }),
    vi.advanceTimersByTimeAsync(30_001),
  ]);
  expect(worker.stop).toHaveBeenCalledOnce();
});
it("本文と警告を受け取り、変換後は Worker を残さない", async () => {
  const result = { markdown: "# 報告", warnings: true };
  worker.post.mockImplementation(function (this: Worker) {
    this.onmessage?.(new MessageEvent("message", { data: result }));
  });
  await expect(importWord(file, new AbortController().signal)).resolves.toEqual(
    result,
  );
  expect(worker.post).toHaveBeenCalledWith(file);
  expect(worker.stop).toHaveBeenCalledOnce();
});
it.each(["invalid", "complex", "empty"])(
  "処理失敗を原因別に識別する (%s)",
  async (code) => {
    worker.post.mockImplementation(function (this: Worker) {
      this.onmessage?.(new MessageEvent("message", { data: { code } }));
    });
    await expect(
      importWord(file, new AbortController().signal),
    ).rejects.toMatchObject({ code });
    expect(worker.stop).toHaveBeenCalledOnce();
  },
);
it("Worker を読み込めなければ失敗を伝えて終了する", async () => {
  worker.post.mockImplementation(function (this: Worker) {
    this.onmessageerror?.(new MessageEvent("messageerror"));
  });
  await expect(
    importWord(file, new AbortController().signal),
  ).rejects.toMatchObject({ code: "invalid" });
  expect(worker.stop).toHaveBeenCalledOnce();
});
