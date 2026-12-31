import { afterEach, it, expect, vi } from "vitest";
import type {
  UsageWorkerReply,
  UsageWorkerRequest,
} from "./markdownUsage.worker.ts";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});
async function start() {
  const scope = {
    onmessage: undefined as
      | ((event: MessageEvent<UsageWorkerRequest>) => void)
      | undefined,
    postMessage: vi.fn<(reply: UsageWorkerReply) => void>(),
  };
  vi.stubGlobal("self", scope);
  await import("./markdownUsage.worker.ts");
  const send = (data: UsageWorkerRequest) =>
    scope.onmessage?.(new MessageEvent("message", { data }));
  return { send, post: scope.postMessage };
}
const request = {
  kind: "search",
  source: "# Setup",
  path: "index.md",
  localOnly: false,
  line: 1,
  files: ["deleted.md", "notes.md"],
} as const;
it("途中のファイルが消えても残りを検索し、照合できたリンクと未読数を返す", async () => {
  const { send, post } = await start();
  send(request);
  expect(post).toHaveBeenCalledExactlyOnceWith({
    kind: "read",
    path: "deleted.md",
    maxBytes: 524288,
  });
  send({ kind: "document" });
  await vi.waitFor(() =>
    expect(post).toHaveBeenNthCalledWith(2, {
      kind: "read",
      path: "notes.md",
      maxBytes: 524288,
    }),
  );
  send({ kind: "document", content: "[設置](index.md#setup)" });
  await vi.waitFor(() =>
    expect(post.mock.calls[2]?.[0]).toMatchObject({
      kind: "results",
      results: {
        unread: 1,
        matches: [{ path: "notes.md", line: 1, column: 1 }],
      },
    }),
  );
});
it("対象の原稿が上限を超えたときは一致なしにしない", async () => {
  const { send, post } = await start();
  send({ ...request, source: "あ".repeat(200000) });
  await vi.waitFor(() =>
    expect(post).toHaveBeenCalledExactlyOnceWith({
      kind: "results",
      results: { kind: "size" },
    }),
  );
});
