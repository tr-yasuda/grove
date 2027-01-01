import { expect, it, vi } from "vitest";
import type { FillRequest } from "./markdownFill.worker.ts";
it("ワーカーが変更案、見出し、巨大な表を区別する", async () => {
  const worker: {
    postMessage: ReturnType<typeof vi.fn>;
    onmessage?: (event: { data: FillRequest }) => void;
  } = { postMessage: vi.fn() };
  vi.stubGlobal("self", worker);
  try {
    await import("./markdownFill.worker.ts");
    const send = (text: string) =>
      worker.onmessage?.({ data: { text, line: 1, width: 10, tabSize: 4 } });
    send("one two three");
    expect(worker.postMessage).toHaveBeenLastCalledWith({
      plan: {
        first: 1,
        last: 1,
        before: "one two three",
        after: "one two\nthree",
      },
    });
    send("# title");
    expect(worker.postMessage).toHaveBeenLastCalledWith({ issue: "structure" });
    send(
      [
        "a|".repeat(101),
        "-|".repeat(101),
        ...Array<string>(100).fill("b|"),
      ].join("\n"),
    );
    expect(worker.postMessage).toHaveBeenLastCalledWith({ issue: "limit" });
  } finally {
    vi.unstubAllGlobals();
  }
});
