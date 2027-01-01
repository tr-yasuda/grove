import { expect, it, vi } from "vitest";
import type { SchemaInput } from "./jsonSchemaAnalysis.ts";
it("未保存の値の診断を返し、解析が例外で終わった場合は成功と表示しない", async () => {
  const port: {
    postMessage: ReturnType<typeof vi.fn>;
    onmessage?: (event: { data: SchemaInput }) => Promise<void>;
  } = { postMessage: vi.fn() };
  vi.stubGlobal("self", port);
  try {
    const analysis = await import("./jsonSchemaAnalysis.ts");
    await import("./jsonSchema.worker.ts");
    const data = {
      text: "42",
      schema: '{"type":"string"}',
      path: "data.json",
      schemaPath: "rules.json",
    };
    await port.onmessage?.({ data });
    expect(port.postMessage).toHaveBeenCalledWith({
      diagnostics: [expect.objectContaining({ start: 0, end: 2 })],
      completions: [],
    });
    vi.spyOn(analysis, "analyzeJsonSchema").mockRejectedValueOnce(Error());
    await port.onmessage?.({ data });
    expect(port.postMessage).toHaveBeenLastCalledWith({
      issue: "schema",
      diagnostics: [],
      completions: [],
    });
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
