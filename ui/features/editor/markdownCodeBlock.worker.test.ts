import { expect, it, vi } from "vitest";
import type { CodeBlockRequest } from "./markdownCodeBlockRequest.ts";
it("ワーカーが言語と選択範囲から確定前のプレビューを返す", async () => {
  const worker: {
    onmessage?: (e: { data: CodeBlockRequest }) => void;
    postMessage: ReturnType<typeof vi.fn>;
  } = { postMessage: vi.fn() };
  vi.stubGlobal("self", worker);
  try {
    await import("./markdownCodeBlock.worker.ts");
    worker.onmessage?.({
      data: { text: "one\n\ntwo", start: 5, end: 7, language: "go" },
    });
    expect(worker.postMessage).toHaveBeenCalledWith({
      kind: "edit",
      from: 5,
      to: 8,
      cursor: 11,
      replacement: "```go\ntwo\n```",
    });
  } finally {
    vi.unstubAllGlobals();
  }
});
