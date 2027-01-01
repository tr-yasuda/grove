import { expect, it, vi } from "vitest";
import type { YamlRenameRequest } from "./yamlRenameRequest.ts";
it("ワーカーが現在の定義と改名案を区別する", async () => {
  const worker: {
    onmessage?: (e: { data: YamlRenameRequest }) => void;
    postMessage: ReturnType<typeof vi.fn>;
  } = { postMessage: vi.fn() };
  vi.stubGlobal("self", worker);
  try {
    await import("./yamlRename.worker.ts");
    const source = { text: "a: &x 1", start: 4, end: 4, maxEdits: 1 };
    worker.onmessage?.({ data: source });
    expect(worker.postMessage).toHaveBeenLastCalledWith({
      kind: "target",
      document: 1,
      name: "x",
      count: 1,
      definition: 3,
    });
    worker.onmessage?.({ data: { ...source, name: "green" } });
    expect(worker.postMessage).toHaveBeenLastCalledWith({
      kind: "plan",
      after: "a: &green 1",
      edits: [{ start: 4, end: 5 }],
    });
  } finally {
    vi.unstubAllGlobals();
  }
});
