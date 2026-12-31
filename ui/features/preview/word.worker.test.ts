import { afterEach, expect, it, vi } from "vitest";
afterEach(() => vi.unstubAllGlobals());
it("変換可能な本文は Word ファイルで返し、省略された本文は送信しない", async () => {
  const scope: {
    onmessage?: (event: MessageEvent<string>) => Promise<void>;
    postMessage: ReturnType<typeof vi.fn>;
  } = { postMessage: vi.fn() };
  vi.stubGlobal("self", scope);
  await import("./word.worker.ts");
  await scope.onmessage?.(
    new MessageEvent("message", { data: "<h1>項目</h1>" }),
  );
  expect(scope.postMessage).toHaveBeenCalledExactlyOnceWith(expect.any(Blob));
  await scope.onmessage?.(
    new MessageEvent("message", { data: "<video>映像</video>" }),
  );
  expect(scope.postMessage).toHaveBeenNthCalledWith(2, null);
});
