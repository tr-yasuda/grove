import { afterEach, expect, it, vi } from "vitest";
import type {
  CodePatternQuery,
  CodePatternResult,
} from "./codePatternQuery.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("Worker は同じ名前の照合結果と構文エラーを返す", async () => {
  const worker = {
    onmessage: undefined as
      | ((event: MessageEvent<CodePatternQuery>) => void)
      | undefined,
    postMessage: vi.fn<(result: CodePatternResult) => void>(),
  };
  vi.stubGlobal("self", worker);
  await import("./codePattern.worker.ts");

  const text = "check(order.id, order.id); check(order.id, draft.id);";
  const file = { text, language: "typescript", path: "orders.ts" } as const;
  worker.onmessage?.(
    new MessageEvent("message", {
      data: { ...file, pattern: "check($id$, $id$)" },
    }),
  );
  worker.onmessage?.(
    new MessageEvent("message", { data: { ...file, pattern: "check(" } }),
  );
  expect(worker.postMessage.mock.calls).toEqual([
    [
      {
        matches: [{ offset: 0, preview: "check(order.id, order.id)" }],
        limited: false,
      },
    ],
    [{ error: "pattern" }],
  ]);
});
