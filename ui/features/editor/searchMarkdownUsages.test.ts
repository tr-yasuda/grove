import { beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { searchMarkdownUsages } from "./searchMarkdownUsages.ts";
import type {
  UsageWorkerReply,
  UsageWorkerRequest,
} from "./markdownUsage.worker.ts";

const worker = vi.hoisted(() => ({
  postMessage: vi.fn<(message: UsageWorkerRequest) => void>(),
  terminate: vi.fn(),
  onmessage: undefined as
    | ((event: MessageEvent<UsageWorkerReply>) => void)
    | undefined,
  onerror: undefined as (() => void) | undefined,
}));

vi.mock("./markdownUsage.worker.ts?worker", () => ({
  default: function FakeWorker() {
    return worker;
  },
}));

const query = {
  source: "# Title",
  path: "index.md",
  line: 1,
  files: ["guide.md", "missing.md"],
  localOnly: false,
};
const receive = (reply: UsageWorkerReply) =>
  worker.onmessage?.(new MessageEvent("message", { data: reply }));

beforeEach(() => vi.clearAllMocks());

it("Markdown の読み込みの成否を Worker に渡し、結果を受け取ったら Worker を終了する", async () => {
  const read = vi
    .fn<(path: string) => Promise<string>>()
    .mockRejectedValueOnce(Error("読み込めません"))
    .mockResolvedValueOnce("[link](index.md#title)");
  const pending = searchMarkdownUsages(
    query,
    read,
    new AbortController().signal,
  );
  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({
    kind: "search",
    ...query,
  });
  receive({ kind: "read", path: "missing.md", maxBytes: 512 * 1024 });
  await vi.waitFor(() =>
    expect(worker.postMessage).toHaveBeenNthCalledWith(2, {
      kind: "document",
      content: undefined,
    }),
  );
  receive({ kind: "read", path: "guide.md", maxBytes: 512 * 1024 });
  await vi.waitFor(() =>
    expect(worker.postMessage).toHaveBeenNthCalledWith(3, {
      kind: "document",
      content: "[link](index.md#title)",
    }),
  );
  const results = { kind: "missing" } as const;
  receive({ kind: "results", results });
  await expect(pending).resolves.toEqual(results);
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(read.mock.calls).toEqual([
    ["missing.md", 512 * 1024],
    ["guide.md", 512 * 1024],
  ]);
});

it("作業の切り替えで Worker を終了し、後から読み込めた Markdown を送らない", async () => {
  const content = deferred<string>();
  const controller = new AbortController();
  const read = vi.fn(() => content.promise);
  const pending = searchMarkdownUsages(query, read, controller.signal);
  receive({ kind: "read", path: "guide.md", maxBytes: 512 * 1024 });
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  content.resolve("[link](index.md#title)");
  await content.promise;
  receive({ kind: "read", path: "late.md", maxBytes: 512 * 1024 });
  expect(read).toHaveBeenCalledExactlyOnceWith("guide.md", 512 * 1024);
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({
    kind: "search",
    ...query,
  });
});

it("Worker 自体の失敗で検索を中断し、ファイルを開かない", async () => {
  const read = vi.fn();
  const pending = searchMarkdownUsages(
    query,
    read,
    new AbortController().signal,
  );
  worker.onerror?.();
  await expect(pending).rejects.toThrow("Could not search Markdown links");
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(read).not.toHaveBeenCalled();
});
it.each([
  { ...query, localOnly: true },
  { ...query, files: [] },
])(
  "検索範囲外の読み込みを Worker が求めても実行しない [%#]",
  async (request) => {
    const read = vi.fn();
    const pending = searchMarkdownUsages(
      request,
      read,
      new AbortController().signal,
    );
    receive({ kind: "read", path: "guide.md", maxBytes: 524288 });
    await expect(pending).rejects.toThrow("Could not search Markdown links");
    expect(read).not.toHaveBeenCalled();
    expect(worker.terminate).toHaveBeenCalledOnce();
  },
);
it("送信に失敗した Worker を終了する", async () => {
  worker.postMessage.mockImplementationOnce(() => {
    throw Error("unavailable");
  });
  await expect(
    searchMarkdownUsages(query, vi.fn(), new AbortController().signal),
  ).rejects.toThrow("Could not search Markdown links");
  expect(worker.terminate).toHaveBeenCalledOnce();
});
it("解析失敗の応答で検索を失敗として終了する", async () => {
  const pending = searchMarkdownUsages(
    query,
    vi.fn(),
    new AbortController().signal,
  );
  receive({ kind: "failed" });
  await expect(pending).rejects.toThrow("Could not search Markdown links");
  expect(worker.terminate).toHaveBeenCalledOnce();
});
it("応答しない解析を打ち切り、遅れて届いた読み込み要求を無視する", async () => {
  vi.useFakeTimers();
  try {
    const read = vi.fn();
    const pending = searchMarkdownUsages(
      query,
      read,
      new AbortController().signal,
    );
    vi.advanceTimersByTime(15000);
    await expect(pending).resolves.toEqual({ kind: "timeout" });
    receive({ kind: "read", path: "guide.md", maxBytes: 524288 });
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
