import { expect, test } from "vitest";
import { readLcovHits } from "../build/lcov.ts";
import { coverageOfAddedLines } from "./coverageLines.ts";

const changes = [
  { modifiedStartLineNumber: 1, modifiedEndLineNumber: 0 },
  { modifiedStartLineNumber: 3, modifiedEndLineNumber: 8 },
  { modifiedStartLineNumber: 10, modifiedEndLineNumber: 11 },
];

test("変更後のパスと追加行で、正の実行回数、ゼロ、記録なしを区別する", () => {
  const result = readLcovHits(
    [
      "SF:old/path.ts",
      "DA:4,1",
      "end_of_record",
      "SF:/elsewhere/path.ts",
      "DA:5,1",
      "end_of_record",
      "SF:path.ts",
      "DA:2,1",
      "DA:3,1",
      "DA:5,0",
      "DA:6,0",
      "DA:8,12",
      "DA:9,0",
      "DA:10,1",
      "end_of_record",
    ].join("\n"),
    ["path.ts", "/current-worktree/path.ts"],
  );
  if (!("hits" in result)) throw Error("LCOV を読み込めません。");
  expect(coverageOfAddedLines(changes, result.hits)).toEqual({
    covered: [
      { start: 3, end: 3 },
      { start: 8, end: 8 },
      { start: 10, end: 10 },
    ],
    uncovered: [{ start: 5, end: 6 }],
    unrecorded: [
      { start: 4, end: 4 },
      { start: 7, end: 7 },
      { start: 11, end: 11 },
    ],
  });
});

test("今回の計測にファイルの記録がなければ、追加行を未記録として扱う", () => {
  const result = readLcovHits(
    "SF:/other/worktree/path.ts\nDA:3,0\nend_of_record\n",
    ["path.ts", "/current-worktree/path.ts"],
  );
  if (!("hits" in result)) throw Error("LCOV を読み込めません。");
  expect(coverageOfAddedLines(changes, result.hits)).toEqual({
    covered: [],
    uncovered: [],
    unrecorded: [
      { start: 3, end: 8 },
      { start: 10, end: 11 },
    ],
  });
});
