import { expect, it } from "vitest";
import { parseSarifReport } from "./parseSarifReport.ts";
import { sarifRange } from "./sarifRange.ts";

const revision = "0".repeat(64);
const repositoryUri = "https://example.invalid/our/repo";
const driver = { name: "scan" };

function report(run: object) {
  const parsed = parseSarifReport(
    JSON.stringify({
      version: "2.1.0",
      runs: [{ tool: { driver }, ...run }],
    }),
  );
  if ("error" in parsed) throw Error(parsed.error);
  return parsed;
}

function finding(artifactLocation: object, region: object = { startLine: 4 }) {
  return {
    ruleId: "R1",
    message: { text: "inspect" },
    locations: [{ physicalLocation: { artifactLocation, region } }],
  };
}

it("URI 基点を展開し、索引と一致するファイルを最も深いリポジトリに対応付ける", () => {
  const parsed = report({
    originalUriBaseIds: {
      root: { uri: "file:///ci/tree/" },
      pkg: { uri: "packages/pkg/", uriBaseId: "root" },
    },
    artifacts: [{ location: { uri: "file:///ci/tree/packages/pkg/a%20b.ts" } }],
    versionControlProvenance: [
      {
        repositoryUri: "https://example.invalid/parent",
        revisionId: "1".repeat(64),
        mappedTo: { uri: "./", uriBaseId: "root" },
      },
      {
        repositoryUri,
        revisionId: revision,
        mappedTo: { uri: "./", uriBaseId: "pkg" },
      },
    ],
    results: [
      finding({ uri: "./a%20b.ts", uriBaseId: "pkg", index: 0 }),
      finding({ index: 0 }),
    ],
  });
  expect(parsed.findings.map((result) => result.locations[0].source)).toEqual([
    { path: "a b.ts", revision: { kind: "recorded", repositoryUri, revision } },
    { path: "a b.ts", revision: { kind: "recorded", repositoryUri, revision } },
  ]);
});

it("基点だけの親と末尾スラッシュのない副リポジトリを対応付ける", () => {
  const parsed = report({
    originalUriBaseIds: { root: { uri: "file:///ci/tree/" } },
    versionControlProvenance: [
      {
        repositoryUri: "https://example.invalid/parent",
        revisionId: "1".repeat(64),
        mappedTo: { uriBaseId: "root" },
      },
      {
        repositoryUri,
        revisionId: revision,
        mappedTo: { uri: "nested", uriBaseId: "root" },
      },
    ],
    results: [finding({ uri: "nested/a.ts", uriBaseId: "root" })],
  });
  expect(parsed.findings[0].locations[0].source).toEqual({
    path: "a.ts",
    revision: { kind: "recorded", repositoryUri, revision },
  });
});

it("索引の矛盾、経路の逸脱、外部 URI、URI 基点の循環では指摘だけを残す", () => {
  const invalidArtifacts = [
    { uri: "b.ts", index: 0 },
    { uri: "a.ts", index: 9 },
    { uri: "a.ts", index: 1 },
    { uri: "../a.ts" },
    { uri: "%2e%2e/a.ts" },
    { uri: "dir%2Fa.ts" },
    { uri: "dir%5Ca.ts" },
    { uri: "dir/%00a.ts" },
    { uri: ".git/config" },
    { uri: "file://elsewhere/path/a.ts" },
    { uri: "https://example.invalid/a.ts" },
    { uri: "a.ts", uriBaseId: "first" },
  ];
  const parsed = report({
    artifacts: [
      { location: { uri: "a.ts" } },
      { location: { uri: "a.ts" }, parentIndex: 0 },
    ],
    originalUriBaseIds: {
      first: { uri: "one/", uriBaseId: "second" },
      second: { uri: "two/", uriBaseId: "first" },
    },
    results: invalidArtifacts.map((location) => finding(location)),
  });
  expect(parsed.findings).toHaveLength(invalidArtifacts.length);
  expect(
    parsed.findings.every(
      (finding) =>
        finding.message === "inspect" &&
        finding.locations[0].source === undefined,
    ),
  ).toBe(true);
});

it("複数のリポジトリが同じルートを指定した場合は版を選ばない", () => {
  const mappedTo = { uri: "file:///ci/tree/" };
  const parsed = report({
    versionControlProvenance: [
      { repositoryUri, revisionId: revision, mappedTo },
      { repositoryUri, revisionId: "1".repeat(64), mappedTo },
    ],
    results: [finding({ uri: "file:///ci/tree/a.ts" })],
  });
  expect(parsed.findings[0].locations[0].source).toBeUndefined();
});

it("由来ありの不明な版とパスは利用者が指定できる未記録の版と区別する", () => {
  const results = [finding({ uri: "a.ts" })];
  expect(report({ results }).findings[0].locations[0].source).toEqual({
    path: "a.ts",
  });
  expect(
    report({
      versionControlProvenance: [{ repositoryUri, revisionId: "main" }],
      results,
    }).findings[0].locations[0].source,
  ).toBeUndefined();
});

it("ルールの既定の深刻度とメッセージが本文に解決される", () => {
  const parsed = report({
    tool: {
      driver: {
        name: "lint",
        rules: [
          {
            id: "R1",
            defaultConfiguration: { level: "note" },
            messageStrings: { issue: { text: "Inspect {0}" } },
          },
        ],
      },
    },
    results: [
      { ruleIndex: 0, message: { id: "issue", arguments: ["a.ts"] } },
      { kind: "pass", ruleIndex: 0, message: { text: "Inspected" } },
    ],
  });
  expect(
    parsed.findings.map(({ rule, severity, message }) => ({
      rule,
      severity,
      message,
    })),
  ).toEqual([
    { rule: "R1", severity: "note", message: "Inspect a.ts" },
    { rule: "R1", severity: "none", message: "Inspected" },
  ]);
});

it("実行時の深刻度を優先し、メッセージのリテラル括弧を保つ", () => {
  const parsed = report({
    tool: {
      driver: {
        name: "lint",
        rules: [{ id: "R1", defaultConfiguration: { level: "note" } }],
      },
    },
    invocations: [
      {
        executionSuccessful: true,
        ruleConfigurationOverrides: [
          { descriptor: { id: "R1" }, configuration: { level: "error" } },
        ],
      },
    ],
    results: [{ invocationIndex: 0 }, {}, { invocationIndex: -1 }].map(
      (provenance) => ({
        ruleIndex: 0,
        provenance,
        message: { text: "{{0}} と {0}", arguments: ["a"] },
      }),
    ),
  });
  expect(
    parsed.findings.map(({ rule, severity, message }) => ({
      rule,
      severity,
      message,
    })),
  ).toEqual([
    { rule: "R1", severity: "error", message: "{0} と a" },
    { rule: "R1", severity: "error", message: "{0} と a" },
    { rule: "R1", severity: "note", message: "{0} と a" },
  ]);
});

it("サイズ上限、指摘件数上限、結果なし、バージョン違いを区別する", () => {
  expect(parseSarifReport(" ".repeat(8 * 1024 * 1024 + 1))).toEqual({
    error: "tooLarge",
  });
  expect(
    parseSarifReport(
      JSON.stringify({
        version: "2.1.0",
        runs: [
          {
            tool: { driver },
            results: Array.from({ length: 10_001 }, () => ({
              message: { text: "x" },
            })),
          },
        ],
      }),
    ),
  ).toEqual({ error: "tooLarge" });
  expect(report({ results: null })).toEqual({ findings: [], incomplete: true });
  expect(report({ results: [] })).toEqual({ findings: [], incomplete: false });
  expect(parseSarifReport('{"version":"2.0","runs":[]}')).toEqual({
    error: "invalid",
  });
});

it("Unicode コードポイントと UTF-16 の列が同じ文字範囲を開く", () => {
  const text = "前置き\r\nA😀B\r\nC";
  const selected = {
    startLineNumber: 2,
    startColumn: 4,
    endLineNumber: 3,
    endColumn: 2,
  };
  expect(
    sarifRange(
      text,
      { startLine: 2, startColumn: 3, endLine: 3, endColumn: 2 },
      "unicodeCodePoints",
    ),
  ).toEqual(selected);
  expect(
    sarifRange(
      text,
      { startLine: 2, startColumn: 4, endLine: 3, endColumn: 2 },
      "utf16CodeUnits",
    ),
  ).toEqual(selected);
});

it("報告行の外側やサロゲートペアの途中を指す位置を丸めない", () => {
  const text = "A😀B\n";
  const startLine = 1;
  expect(sarifRange(text, { startLine, endLine: 9 })).toBeUndefined();
  expect(
    sarifRange(
      text,
      { startLine, startColumn: 7, endLine: 1 },
      "unicodeCodePoints",
    ),
  ).toBeUndefined();
  expect(
    sarifRange(
      text,
      { startLine, startColumn: 3, endLine: 1 },
      "utf16CodeUnits",
    ),
  ).toBeUndefined();
  expect(
    sarifRange(text, { startLine, startColumn: 3, endLine: 1 }),
  ).toBeUndefined();
});

it("SARIF と Monaco の改行の数え方が異なる場合も位置を変換する", () => {
  expect(
    sarifRange(
      "A\u2028😀B\n",
      {
        startLine: 2,
        startColumn: 2,
        endLine: 2,
      },
      "unicodeCodePoints",
      ["\u2028", "\n"],
    ),
  ).toEqual({
    startLineNumber: 1,
    startColumn: 5,
    endLineNumber: 1,
    endColumn: 6,
  });
});

it("行・列と文字オフセットが両方記録されている場合は両者を照合する", () => {
  const source = "A😀B";
  const region = {
    startLine: 1,
    startColumn: 2,
    endLine: 1,
    endColumn: 3,
    charOffset: 1,
    charLength: 1,
  };
  expect(sarifRange(source, region, "unicodeCodePoints")).toEqual({
    startLineNumber: 1,
    startColumn: 2,
    endLineNumber: 1,
    endColumn: 4,
  });
  expect(
    sarifRange(source, { ...region, charOffset: 2 }, "unicodeCodePoints"),
  ).toBeUndefined();
});

it("ルールの列をずらす他のエンコーディングでは指摘だけを表示し、artifact 指定を優先する", () => {
  const parsed = report({
    defaultEncoding: "windows-1252",
    artifacts: [
      { location: { uri: "utf8.ts" }, encoding: "UTF-8" },
      { location: { uri: "non-utf8.ts" }, encoding: "UTF-16LE" },
    ],
    results: [
      finding({ uri: "default.ts" }),
      finding({ index: 0 }),
      finding({ uri: "utf8.ts" }),
      finding({ uri: "non-utf8.ts", index: 1 }),
    ],
  });
  expect(parsed.findings.map(({ locations }) => locations[0].source)).toEqual([
    undefined,
    { path: "utf8.ts" },
    { path: "utf8.ts" },
    undefined,
  ]);
  expect(
    report({
      defaultEncoding: "UTF-8",
      artifacts: [{ location: { uri: "non-utf8.ts" }, encoding: "UTF-16LE" }],
      results: [finding({ index: 0 })],
    }).findings[0].locations[0].source,
  ).toBeUndefined();
});

it("前回の解析だけに含まれる指摘には現在のソースを割り当てない", () => {
  const prior = { ...finding({ uri: "before.ts" }), baselineState: "absent" };
  const parsed = report({ results: [prior] });
  expect(parsed.findings[0]).toMatchObject({
    baselineOnly: true,
    message: "inspect",
  });
  expect(parsed.findings[0].locations[0].source).toBeUndefined();
});

it("報告された抜粋とバイト範囲を Git の本文と照合する", () => {
  const source = "\uFEFFAébc";
  const location = {
    startLine: 1,
    startColumn: 2,
    endLine: 1,
    endColumn: 3,
    snippet: { text: "é" },
    byteOffset: 4,
    byteLength: 2,
  };
  const readRegion = (region: object) =>
    report({ results: [finding({ uri: "a.ts" }, region)] }).findings[0]
      .locations[0].region;
  const region = readRegion(location);
  if (!region) throw Error("位置を読み込めません。");
  expect(sarifRange(source, region, "unicodeCodePoints")).toEqual({
    startLineNumber: 1,
    startColumn: 2,
    endLineNumber: 1,
    endColumn: 3,
  });
  expect(
    sarifRange(source, { ...region, snippet: "b" }, "unicodeCodePoints"),
  ).toBeUndefined();
  expect(
    sarifRange(source, { ...region, byteOffset: 5 }, "unicodeCodePoints"),
  ).toBeUndefined();
});

it("受け入れられた抑制を審査中や却下された抑制と区別する", () => {
  const result = finding({ uri: "src/document.ts" });
  const parsed = report({
    results: [
      {
        ...result,
        suppressions: [
          { kind: "inSource", status: "accepted" },
          { kind: "external", status: "rejected" },
        ],
      },
      {
        ...result,
        suppressions: [{ kind: "external", status: "underReview" }],
      },
      { ...result, suppressions: [{ kind: "external", status: "rejected" }] },
      { ...result, suppressions: [{ kind: "inSource" }] },
      { ...result, suppressions: [{ status: "accepted" }] },
    ],
  });
  expect(
    parsed.findings.map(({ suppressionAccepted }) => suppressionAccepted),
  ).toEqual([true, false, false, false, false]);
});
