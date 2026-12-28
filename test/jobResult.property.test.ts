import assert from "node:assert/strict";
import { fc, test } from "@fast-check/vitest";
import { JobDiagnostics } from "../src/modules/build/jobResult.ts";
import { propertySettings } from "./properties/settings.ts";

const CHUNK_SCENARIOS = 100;
test.prop(
  [
    fc.constantFrom("src/日本語.test.ts", "src/空 白.ts", "other/mine.ts"),
    fc.integer({ min: 1, max: 9999 }),
    fc.integer({ min: 1, max: 90 }),
    fc.integer({ min: 0, max: 90 }),
    fc.array(
      fc.record({
        pipe: fc.constantFrom("stdout", "stderr"),
        size: fc.integer({ min: 1, max: 16 }),
      }),
      { maxLength: 40 },
    ),
  ],
  propertySettings(CHUNK_SCENARIOS),
)(
  "標準出力と標準エラーが途中で入れ替わっても有効な失敗地点と失敗件数を保持する",
  (path, line, failed, passed, steps) => {
    const diagnostics = new JobDiagnostics("/work");
    const stdout = diagnostics.stream();
    const stderr = diagnostics.stream();
    const failure = `Tests  ${failed} failed | ${passed} passed`;
    const chunks = {
      stdout: {
        collect: stdout,
        remaining:
          `:${line}:8\x1b[0m\r\n${failure}\r\nTests  ${failed + passed} passed\n` +
          `❯ /work/${path}:${line}:1\n`,
      },
      stderr: {
        collect: stderr,
        remaining:
          `❯ /work-other/${path}:${line}:8\n` +
          `at test (file:///work/elsewhere/another%20test.mjs:${line + 1}:2)\n`,
      },
    };
    stdout("\x1b[");
    stdout(`33m❯ /work/${path}`);
    stderr(`:${line + 2}:8\r\n`);
    for (const { pipe, size } of steps) {
      const chunk = chunks[pipe];
      chunk.collect(chunk.remaining.slice(0, size));
      chunk.remaining = chunk.remaining.slice(size);
    }
    for (const chunk of Object.values(chunks)) chunk.collect(chunk.remaining);
    const result = diagnostics.evidence("make test", "b".repeat(40));
    assert.equal(result.summary, failure);
    assert.equal(result.locations.length, 2);
    assert.deepEqual(
      new Set(result.locations.map(({ path, line }) => `${path}:${line}`)),
      new Set([`${path}:${line}`, `elsewhere/another test.mjs:${line + 1}`]),
    );
  },
);
