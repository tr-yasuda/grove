import { afterEach, expect, it, vi } from "vitest";
import type { JsonPathQuery, JsonPathResult } from "./jsonPathQuery.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("Worker は現在の本文と式から一致位置を返し、次の依頼の構文エラーを伝える", async () => {
  const worker = {
    onmessage: undefined as
      | ((event: MessageEvent<JsonPathQuery>) => void)
      | undefined,
    postMessage: vi.fn<(reply: JsonPathResult) => void>(),
  };
  vi.stubGlobal("self", worker);
  await import("./jsonPath.worker.ts");

  const text = '{"orders":[{"id":"draft"}]}';
  worker.onmessage?.(
    new MessageEvent("message", {
      data: { text, expression: "$.orders[*].id" },
    }),
  );
  worker.onmessage?.(
    new MessageEvent("message", { data: { text, expression: "$.orders[" } }),
  );
  expect(worker.postMessage.mock.calls).toEqual([
    [
      {
        matches: [
          { offset: 17, path: "$['orders'][0]['id']", value: '"draft"' },
        ],
        limited: false,
      },
    ],
    [{ error: "query" }],
  ]);
});
