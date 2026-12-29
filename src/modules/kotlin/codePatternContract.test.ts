import { expect, test } from "vitest";
import {
  KOTLIN_PATTERN_MAX_MATCHES,
  readKotlinPatternResult,
} from "./codePatternContract.ts";

test("空の結果と同じ列から始まる内側の式を本文順に解釈する", () => {
  expect(readKotlinPatternResult("matches\n", 0)).toEqual({
    kind: "matches",
    matches: [],
    limited: false,
  });
  expect(
    readKotlinPatternResult("matches\r\n0\t4\r\n0\t2\r\n5\t6\r\n", 6),
  ).toEqual({
    kind: "matches",
    matches: [
      { start: 0, end: 4 },
      { start: 0, end: 2 },
      { start: 5, end: 6 },
    ],
    limited: false,
  });
});

test.each([
  "malformed",
  "querySyntax\n0\t1",
  "matches\nnot a range",
  "matches\n0\t0",
  "matches\n0\t7",
  "matches\n3\t4\n2\t4",
  "matches\n2\t4\n2\t4",
  "matches\n2\t4\n2\t5",
  "limited\n0\t4",
])("壊れた出力 %j から移動位置を返さない", (output) => {
  expect(readKotlinPatternResult(output, 6)).toEqual({ kind: "invalidOutput" });
});

test("範囲の件数が上限を超えている出力を拒否する", () => {
  const rows = "0\t1\n".repeat(KOTLIN_PATTERN_MAX_MATCHES + 1);
  expect(readKotlinPatternResult("matches\n" + rows, 1)).toEqual({
    kind: "invalidOutput",
  });
});

test.each(["querySyntax", "sourceSyntax"])(
  "検索式と本文の構文エラーを区別し、位置が付いた %s は拒否する",
  (kind) => {
    expect(readKotlinPatternResult(kind + "\r\n", 1)).toEqual({ kind });
    expect(readKotlinPatternResult(kind + "\n0\t1\n", 1)).toEqual({
      kind: "invalidOutput",
    });
  },
);
