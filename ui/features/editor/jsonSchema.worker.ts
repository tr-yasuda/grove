import {
  analyzeJsonSchema,
  type SchemaInput,
  type SchemaResult,
} from "./jsonSchemaAnalysis.ts";

self.onmessage = async ({ data }: MessageEvent<SchemaInput>) => {
  try {
    self.postMessage(await analyzeJsonSchema(data));
  } catch {
    self.postMessage({
      issue: "schema",
      diagnostics: [],
      completions: [],
    } satisfies SchemaResult);
  }
};
