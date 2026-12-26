import assert from "node:assert/strict";
import { fc, test } from "@fast-check/vitest";
import { JobDiagnostics } from "../src/modules/build/jobResult.ts";
import { propertySettings } from "./properties/settings.ts";

// Include splits inside color escapes, paths, line numbers and CRLF.
const CHUNK_SCENARIOS = 100;
test.prop(
  [fc.array(fc.integer({ min: 1, max: 16 }), { maxLength: 40 })],
  propertySettings(CHUNK_SCENARIOS),
)("出力チャンクの区切りに依存せず失敗地点と件数を保持する", (sizes) => {
  const diagnostics = new JobDiagnostics("/work");
  const collect = diagnostics.stream();
  const log =
    "\x1b[33m❯ /work/src/日本語.test.ts:102:8\x1b[0m\r\nTests  1 failed | 4 passed\n";
  let offset = 0;
  for (const size of sizes) {
    collect(log.slice(offset, offset + size));
    offset += size;
  }
  collect(log.slice(offset));
  const result = diagnostics.evidence("make test", "b".repeat(40));
  assert.equal(result.summary, "Tests  1 failed | 4 passed");
  assert.deepEqual(result.locations, [
    { path: "src/日本語.test.ts", line: 102 },
  ]);
});
