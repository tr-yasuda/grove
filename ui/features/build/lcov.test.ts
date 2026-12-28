import { expect, it } from "vitest";
import { parseLcov } from "./lcov.ts";

it("複数ファイルを集計し、別テストで実行された同じ行は一度だけ数える", () => {
  expect(
    parseLcov(
      [
        "TN:happy path",
        "SF:src/計算.ts",
        "DA:9,0",
        "DA:2,0",
        "DA:3,0",
        "DA:8,1",
        "end_of_record",
        "SF:untouched.ts",
        "LF:0",
        "end_of_record",
        "TN:edge case",
        "SF:src/計算.ts",
        "DA:9,1",
        "DA:7,0",
        "DA:8,0",
        "end_of_record",
      ].join("\r\n"),
    ),
  ).toEqual({
    files: [
      {
        path: "src/計算.ts",
        lineCount: 5,
        missedCount: 3,
        missedRanges: ["2–3", "7"],
      },
      { path: "untouched.ts", lineCount: 0, missedCount: 0, missedRanges: [] },
    ],
  });
});

it.each([
  "",
  "DA:1,0\nend_of_record",
  "SF:file.ts\nDA:1,0",
  "SF:file.ts\nSF:another.ts\nDA:1,0\nend_of_record",
  "SF:file.ts\nDA:0,0\nend_of_record",
  "SF:file.ts\nDA:9007199254740992,1\nend_of_record",
  "SF:file.ts\nDA:1,-1\nend_of_record",
  "SF:file.ts\nDA:bad\nend_of_record",
  "SF:file.ts\nDA:1,0\nDA:1,1\nend_of_record",
  "SF:\nDA:1,0\nend_of_record",
  "SF:invalid\tpath.ts\nend_of_record",
  "SF:file.ts\nDA:1,1\nend_of_record\nTN:next test",
  "SF:file.ts\nDA:1,1\nTN:unexpected test\nend_of_record",
  "TN:first\nTN:second\nSF:file.ts\nend_of_record",
  "SF:file.ts\nVER:\nend_of_record",
  "SF:file.ts\nunrecognized text\nend_of_record",
  "SF:file.ts\nDA:1,0\nend_of_record\nSF:truncated.ts",
  "SF:file.ts\nVER:first\nDA:1,0\nend_of_record\nSF:file.ts\nVER:second\nDA:1,1\nend_of_record",
  "SF:file.ts\nDA:1,0,ABC\nend_of_record\nSF:file.ts\nDA:1,1,XYZ\nend_of_record",
])("集計できないレポートは部分結果を返さない (%j)", (report) => {
  expect(parseLcov(report)).toEqual({ error: "invalid" });
});

it("関数・分岐の記録があっても同じ版の行別記録だけを集計する", () => {
  const report = [
    "\uFEFFTN:first",
    "SF:src/calc.ts",
    "VER:revision",
    "FN:2,calculate",
    "BRDA:2,0,0,0",
    "DA:2,1,checksum",
    "LF:1",
    "LH:1",
    "end_of_record",
    "TN:second",
    "SF:src/calc.ts",
    "VER:revision",
    "DA:2,0,checksum",
    "DA:3,0",
    "end_of_record",
  ].join("\n");
  expect(parseLcov(report)).toEqual({
    files: [
      {
        path: "src/calc.ts",
        lineCount: 2,
        missedCount: 1,
        missedRanges: ["3"],
      },
    ],
  });
});

it("上限を超えるレポートは部分結果を返さない", () => {
  const report =
    "SF:file.ts\n" + "# source\n".repeat(250_000) + "end_of_record\n";
  expect(parseLcov(report)).toEqual({ error: "tooLarge" });
});

it.each(["LF:2\nLH:0", "LF:1\nLH:1", "LF:1\nLF:1", "LF:-1"])(
  "集計値が行の記録と矛盾するレポートを拒否する (%j)",
  (summary) => {
    expect(parseLcov(`SF:file.ts\nDA:1,0\n${summary}\nend_of_record`)).toEqual({
      error: "invalid",
    });
  },
);

it.each(["\n", "\r\n", " \t\r\n"])("空行 %j を上限から除く", (blank) => {
  const record = "SF:x.ts\nDA:5,0\nend_of_record\n";
  expect(parseLcov(blank.repeat(249_998) + record)).toEqual({
    files: [
      { path: "x.ts", lineCount: 1, missedCount: 1, missedRanges: ["5"] },
    ],
  });
});
