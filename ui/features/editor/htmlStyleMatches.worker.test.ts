import { afterEach, expect, it, vi } from "vitest";
import type {
  HtmlStyleWorkerReply,
  HtmlStyleWorkerRequest,
} from "./htmlStyleMatches.worker.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("Worker は不足している CSS の応答後も次のリンクを読み込み、該当するセレクターを返す", async () => {
  const scope = {
    onmessage: undefined as
      | ((event: MessageEvent<HtmlStyleWorkerRequest>) => void)
      | undefined,
    postMessage: vi.fn<(reply: HtmlStyleWorkerReply) => void>(),
  };
  vi.stubGlobal("self", scope);
  await import("./htmlStyleMatches.worker.ts");
  const receive = (request: HtmlStyleWorkerRequest) =>
    scope.onmessage?.(new MessageEvent("message", { data: request }));
  const source = `<link rel=stylesheet href=missing.css>
<link rel=stylesheet href=present.css>
<p class=sale>商品</p>`;
  receive({
    kind: "search",
    source,
    path: "order.html",
    cursor: source.indexOf("class=sale") + 7,
  });
  expect(scope.postMessage).toHaveBeenCalledExactlyOnceWith({
    kind: "read",
    path: "missing.css",
    maxBytes: 512 * 1024,
  });
  receive({ kind: "stylesheet" });
  await vi.waitFor(() =>
    expect(scope.postMessage).toHaveBeenNthCalledWith(2, {
      kind: "read",
      path: "present.css",
      maxBytes: 512 * 1024,
    }),
  );
  receive({ kind: "stylesheet", css: "footer .sale {}" });
  await vi.waitFor(() =>
    expect(scope.postMessage).toHaveBeenNthCalledWith(3, {
      kind: "results",
      results: {
        kind: "matches",
        className: "sale",
        partial: true,
        matches: [
          {
            path: "present.css",
            line: 1,
            column: 8,
            selector: "footer .sale",
            version: expect.any(String),
          },
        ],
      },
    }),
  );
});
