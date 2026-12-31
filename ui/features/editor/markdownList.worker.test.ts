import { expect, it, vi } from "vitest";
import type { ListRequest } from "./markdownList.worker.ts";
it("ワーカーは適用できる行と対象外を区別して返す", async () => {
  const worker: {
    postMessage: ReturnType<typeof vi.fn>;
    onmessage?: (event: { data: ListRequest }) => void;
  } = { postMessage: vi.fn() };
  vi.stubGlobal("self", worker);
  try {
    await import("./markdownList.worker.ts");
    worker.onmessage?.({
      data: { text: "3. A\n4. B", line: 2, start: 0, style: "repeat" },
    });
    expect(worker.postMessage).toHaveBeenLastCalledWith({
      plan: {
        start: 0,
        items: [
          { line: 1, before: "3. A", after: "0. A" },
          { line: 2, before: "4. B", after: "0. B" },
        ],
      },
    });
    worker.onmessage?.({
      data: { text: "文章", line: 1, style: "sequential" },
    });
    expect(worker.postMessage).toHaveBeenLastCalledWith({ issue: "position" });
    worker.onmessage?.({
      data: { text: "一\n二", line: 1, last: 2, format: "task" },
    });
    expect(worker.postMessage).toHaveBeenLastCalledWith({
      plan: {
        items: [
          { line: 1, before: "一", after: "- [ ] 一" },
          { line: 2, before: "二", after: "- [ ] 二" },
        ],
      },
    });
    worker.onmessage?.({
      data: { text: "一\n二", line: 1, last: 1, format: "ordered" },
    });
    expect(worker.postMessage).toHaveBeenLastCalledWith({ issue: "structure" });
    const table = [
      "a|".repeat(101),
      "-|".repeat(101),
      ...Array<string>(100).fill("b|"),
    ].join("\n");
    worker.onmessage?.({
      data: { text: "1. 対象\n\n" + table, line: 1, style: "repeat" },
    });
    expect(worker.postMessage).toHaveBeenLastCalledWith({ issue: "table" });
  } finally {
    vi.unstubAllGlobals();
  }
});
