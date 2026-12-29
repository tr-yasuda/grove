import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import {
  textMateBundle,
  textMateSample,
} from "../../../../test/fixtures/textMate.ts";
import type { TextMateRequest, TextMateResult } from "./protocol.ts";

vi.mock("vscode-oniguruma/release/onig.wasm?url&inline", async () => {
  const path = createRequire(import.meta.url).resolve(
    "vscode-oniguruma/release/onig.wasm",
  );
  const wasm = await readFile(path);
  return { default: `data:application/wasm;base64,${wasm.toString("base64")}` };
});

const worker = {
  onmessage: (_event: { data: TextMateRequest }) => {},
  postMessage: (_result: TextMateResult) => {},
};

beforeAll(async () => {
  vi.stubGlobal("self", worker);
  await import("./textMate.worker.ts");
});
afterAll(() => vi.unstubAllGlobals());

function run(data: TextMateRequest) {
  return new Promise<TextMateResult>((resolve) => {
    worker.postMessage = resolve;
    worker.onmessage({ data });
  });
}

test("同梱した WASM で文法の確認と参照先を含む色付けを返す", async () => {
  await expect(
    run({ kind: "inspect", bundle: textMateBundle }),
  ).resolves.toMatchObject({
    kind: "bindings",
    bindings: expect.arrayContaining([
      { suffix: ".mll", scope: "source.grove-lexer" },
    ]),
  });
  await expect(
    run({
      kind: "color",
      bundle: textMateBundle,
      scope: "source.grove-lexer",
      source: textMateSample,
    }),
  ).resolves.toMatchObject({
    kind: "spans",
    spans: expect.arrayContaining([
      { line: 3, start: 0, end: 12, color: "comment" },
    ]),
  });
});

test("文法エラーと表示上限を区別して返す", async () => {
  await expect(
    run({
      kind: "color",
      bundle: textMateBundle,
      scope: "source.unknown",
      source: "let",
    }),
  ).resolves.toEqual({ kind: "unavailable", reason: "grammar" });
  await expect(
    run({
      kind: "color",
      bundle: textMateBundle,
      scope: "source.grove-ml",
      source: "x".repeat(16_385),
    }),
  ).resolves.toEqual({ kind: "unavailable", reason: "limit" });
});
