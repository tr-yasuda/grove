import { beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { searchHtmlStyles } from "./htmlStyleSearch.ts";
import type {
  HtmlStyleWorkerReply,
  HtmlStyleWorkerRequest,
} from "./htmlStyleMatches.worker.ts";

const worker = vi.hoisted(() => ({
  postMessage: vi.fn<(message: HtmlStyleWorkerRequest) => void>(),
  terminate: vi.fn(),
  onmessage: undefined as
    | ((event: MessageEvent<HtmlStyleWorkerReply>) => void)
    | undefined,
  onerror: undefined as (() => void) | undefined,
}));

vi.mock("./htmlStyleMatches.worker.ts?worker", () => ({
  default: function FakeWorker() {
    return worker;
  },
}));

const query = {
  source: '<p class="sale">商品</p>',
  path: "order.html",
  cursor: 12,
};
const receive = (reply: HtmlStyleWorkerReply) =>
  worker.onmessage?.(new MessageEvent("message", { data: reply }));

beforeEach(() => vi.clearAllMocks());

it("CSS の読み込みの成否を Worker に渡し、結果を受け取ったら Worker を終了する", async () => {
  const read = vi
    .fn<(path: string) => Promise<string>>()
    .mockRejectedValueOnce(Error("読み込めません"))
    .mockResolvedValueOnce(".sale {}");
  const pending = searchHtmlStyles(query, read, new AbortController().signal);
  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({
    kind: "search",
    ...query,
  });
  receive({ kind: "read", path: "missing.css", maxBytes: 512 * 1024 });
  await vi.waitFor(() =>
    expect(worker.postMessage).toHaveBeenNthCalledWith(2, {
      kind: "stylesheet",
      css: undefined,
    }),
  );
  receive({ kind: "read", path: "theme.css", maxBytes: 512 * 1024 });
  await vi.waitFor(() =>
    expect(worker.postMessage).toHaveBeenNthCalledWith(3, {
      kind: "stylesheet",
      css: ".sale {}",
    }),
  );
  const results: Extract<HtmlStyleWorkerReply, { kind: "results" }>["results"] =
    {
      kind: "matches",
      className: "sale",
      matches: [],
      partial: true,
    };
  receive({ kind: "results", results });
  await expect(pending).resolves.toEqual(results);
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(read.mock.calls).toEqual([
    ["missing.css", 512 * 1024],
    ["theme.css", 512 * 1024],
  ]);
});

it("作業の切り替えで Worker を終了し、後から読み込めた CSS を送らない", async () => {
  const content = deferred<string>();
  const controller = new AbortController();
  const read = vi.fn(() => content.promise);
  const pending = searchHtmlStyles(query, read, controller.signal);
  receive({ kind: "read", path: "theme.css", maxBytes: 512 * 1024 });
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  content.resolve(".sale {}");
  await content.promise;
  receive({ kind: "read", path: "late.css", maxBytes: 512 * 1024 });
  expect(read).toHaveBeenCalledExactlyOnceWith("theme.css", 512 * 1024);
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({
    kind: "search",
    ...query,
  });
});

it("Worker 自体の失敗で検索を中断し、ファイルを開かない", async () => {
  const read = vi.fn();
  const pending = searchHtmlStyles(query, read, new AbortController().signal);
  worker.onerror?.();
  await expect(pending).rejects.toThrow("Could not search HTML styles");
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(read).not.toHaveBeenCalled();
});
