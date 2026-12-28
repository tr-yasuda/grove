import { expect, it } from "vitest";
import { stylelintDiagnostics } from "./stylelintProcess.ts";

const source = "/worktree/packages/site/src/app.css";
const report = (value: unknown) =>
  stylelintDiagnostics(Buffer.from(JSON.stringify(value)), source);

it("無視されたファイルと実際に検査して指摘がないファイルを区別する", () => {
  expect(report([{ source, warnings: [] }])).toEqual({
    kind: "checked",
    total: 0,
    issues: [],
  });
  expect(report([])).toEqual({ kind: "ignored" });
  expect(report([{ source, warnings: [], ignored: true }])).toEqual({
    kind: "ignored",
  });
});

it("ルールの指定が無効な結果を問題なしとして扱わない", () => {
  expect(
    report([
      {
        source,
        warnings: [],
        invalidOptionWarnings: [{ text: "Invalid option value" }],
      },
    ]),
  ).toEqual({ kind: "configuration" });
});

it("自動修正後の本文に対する指摘を現在の本文に表示しない", () => {
  expect(report([{ source, warnings: [], autofixed: true }])).toEqual({
    kind: "autofixed",
  });
});

it("対象と異なる CSS や位置の形式が壊れた指摘を拒否する", () => {
  const warning = {
    line: 2,
    column: 17,
    rule: "color-no-invalid-hex",
    severity: "error",
    text: "Unexpected invalid hex color",
  };
  expect(
    report([{ source: "/different/app.css", warnings: [warning] }]),
  ).toEqual({
    kind: "invalidOutput",
  });
  expect(report([{ source, warnings: [{ ...warning, column: 0 }] }])).toEqual({
    kind: "invalidOutput",
  });
});

it("Stylelint の構文診断とルールの指摘を両方返す", () => {
  expect(
    report([
      {
        source,
        parseErrors: [
          {
            stylelintType: "parseError",
            line: 1,
            column: 1,
            text: "Cannot parse selector",
          },
        ],
        warnings: [
          {
            line: 1,
            column: 16,
            rule: "color-no-invalid-hex",
            severity: "error",
            text: "Unexpected invalid hex color (color-no-invalid-hex)",
          },
        ],
      },
    ]),
  ).toEqual({
    kind: "checked",
    total: 2,
    issues: [
      {
        severity: 2,
        ruleId: null,
        line: 1,
        column: 1,
        message: "Cannot parse selector",
      },
      {
        severity: 2,
        ruleId: "color-no-invalid-hex",
        line: 1,
        column: 16,
        message: "Unexpected invalid hex color",
      },
    ],
  });
});

it("Node.js の警告と同じ標準エラーにある診断 JSON を読む", () => {
  const json = JSON.stringify([{ source, warnings: [] }]);
  const warning = "(node:42) [MODULE_TYPELESS_PACKAGE_JSON] Warning: Testing\n";
  for (const output of [warning + json, json + warning]) {
    expect(stylelintDiagnostics(Buffer.from(output), source)).toEqual({
      kind: "checked",
      total: 0,
      issues: [],
    });
  }
  expect(
    stylelintDiagnostics(Buffer.from("fatal: could not run\n" + json), source),
  ).toEqual({
    kind: "invalidOutput",
  });
});
