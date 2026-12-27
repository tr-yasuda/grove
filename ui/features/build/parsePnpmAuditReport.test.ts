import { expect, it } from "vitest";
import cleanJson from "../../../test/fixtures/pnpm-audit-clean.json?raw";
import apiErrorJson from "../../../test/fixtures/pnpm-audit-error.json?raw";
import reportJson from "../../../test/fixtures/pnpm-audit.json?raw";
import { parsePnpmAuditReport } from "./parsePnpmAuditReport.ts";

it("pnpm 12.30.1 の JSON から検出された版と依存経路を修正版情報と共に読む", () => {
  expect(parsePnpmAuditReport(reportJson)).toEqual({
    countMismatch: false,
    advisories: [
      {
        moduleName: "grove-audit-leaf",
        severity: "high",
        identifier: "GHSA-2222-2222-2222",
        affectedRange: "<1.2.0",
        fix: { range: ">=1.2.0" },
        findings: [
          {
            version: "1.1.0",
            paths: [
              ".>grove-audit-parent>grove-audit-leaf",
              "apps__api>grove-audit-leaf",
            ],
          },
        ],
      },
      {
        moduleName: "grove-audit-unfixed",
        severity: "moderate",
        identifier: "1002",
        affectedRange: "*",
        fix: "unknown",
        findings: [{ version: "1.0.0", paths: [".>grove-audit-unfixed"] }],
      },
    ],
  });
});

it("レジストリのエラー出力を判別し、URL や詳細を結果に含めない", () => {
  expect(parsePnpmAuditReport(apiErrorJson)).toEqual({ error: "auditFailed" });
  expect(
    parsePnpmAuditReport(
      JSON.stringify({
        ...JSON.parse(cleanJson),
        ...JSON.parse(apiErrorJson),
      }),
    ),
  ).toEqual({ error: "auditFailed" });
});

it("0件の監査を読み込み、明細が集計より少ない場合も区別する", () => {
  expect(parsePnpmAuditReport(cleanJson)).toEqual({
    advisories: [],
    countMismatch: false,
  });
  const filteredReport = JSON.parse(reportJson);
  delete filteredReport.advisories["1002"];
  expect(parsePnpmAuditReport(JSON.stringify(filteredReport))).toMatchObject({
    countMismatch: true,
    advisories: [{ moduleName: "grove-audit-leaf" }],
  });
});

it.each([
  "",
  '{"advisories":',
  '{"vulnerabilities":{},"metadata":{}}',
  '{"advisories":{},"metadata":{"vulnerabilities":{}}}',
])("途中までの出力や監査レポートと異なる形式を拒否する (%j)", (text) => {
  expect(parsePnpmAuditReport(text)).toEqual({ error: "invalid" });
});

it("大きな JSON と、上限を超す依存経路を拒否する", () => {
  expect(parsePnpmAuditReport(" ".repeat(1024 * 1024 + 1))).toEqual({
    error: "tooLarge",
  });
  const oversized = JSON.parse(reportJson);
  oversized.advisories["1001"].findings[0].paths = Array.from(
    { length: 2000 },
    () => ".>grove-audit-leaf",
  );
  expect(parsePnpmAuditReport(JSON.stringify(oversized))).toEqual({
    error: "tooLarge",
  });
  const dense = JSON.parse(cleanJson);
  const advisory = oversized.advisories["1001"];
  dense.advisories = Object.fromEntries(
    Array.from({ length: 100 }, (_, index) => [
      String(index),
      {
        ...advisory,
        module_name: "audit-fixture",
        findings: Array.from({ length: 10 }, (_, version) => ({
          version: `1.0.${version}`,
          paths: Array.from({ length: 100 }, () => ".>audit-fixture"),
        })),
      },
    ]),
  );
  const denseReport = JSON.stringify(dense);
  expect(denseReport.length).toBeGreaterThan(1_000_000);
  expect(denseReport.length).toBeLessThan(8 * 1024 * 1024);
  expect(parsePnpmAuditReport(denseReport)).toEqual({ error: "tooLarge" });
});

it("修正版が公開されていない場合と修正版を判定できない場合を区別し、経路に紛れた URL を伏せる", () => {
  const report = JSON.parse(reportJson);
  report.advisories["1002"].patched_versions_unpublished = true;
  report.advisories["1001"].findings[0].paths.push(
    "https://example.invalid/?token=synthetic>grove-audit-leaf",
  );
  const parsed = parsePnpmAuditReport(JSON.stringify(report));
  expect(parsed).toMatchObject({
    advisories: [
      {
        findings: [
          {
            paths: [
              ".>grove-audit-parent>grove-audit-leaf",
              "apps__api>grove-audit-leaf",
              null,
            ],
          },
        ],
      },
      { fix: "unpublished" },
    ],
  });
  expect(JSON.stringify(parsed)).not.toContain("example.invalid");
  expect(JSON.stringify(parsed)).not.toContain("Synthetic unpatched finding");
});

it("括弧付きのワークスペース経路を表示し、精度を失った数値 ID だけを省く", () => {
  const text = reportJson
    .replace("apps__api>", "apps__billing(api)>")
    .replace('"id": 1002', '"id": 9007199254740993');
  expect(parsePnpmAuditReport(text)).toMatchObject({
    advisories: [
      {
        identifier: "GHSA-2222-2222-2222",
        findings: [
          {
            paths: [
              ".>grove-audit-parent>grove-audit-leaf",
              "apps__billing(api)>grove-audit-leaf",
            ],
          },
        ],
      },
      { moduleName: "grove-audit-unfixed", identifier: undefined },
    ],
  });
});

it("角括弧、空白、Unicode を含むワークスペース名をレポートの表記で保持する", () => {
  const input = reportJson.replace("apps__api>", "apps__請求 [api]>");
  expect(parsePnpmAuditReport(input)).toMatchObject({
    advisories: [
      {
        findings: [
          {
            paths: [
              ".>grove-audit-parent>grove-audit-leaf",
              "apps__請求 [api]>grove-audit-leaf",
            ],
          },
        ],
      },
      { moduleName: "grove-audit-unfixed" },
    ],
  });
});

it("依存するパッケージに結び付かない経路を伏せ、単一パッケージの記録は保持する", () => {
  const input = JSON.parse(reportJson);
  input.advisories["1001"].findings[0].paths = [
    "grove-audit-leaf",
    ".>another-leaf",
    ">grove-audit-leaf",
    "apps/../outside>grove-audit-leaf",
    ".>unknown package>grove-audit-leaf",
    `${"a".repeat(2048)}>grove-audit-leaf`,
  ];
  input.advisories["1001"].patched_versions = "";
  input.advisories["1001"].patched_versions_unpublished = true;
  input.advisories["1001"].vulnerable_versions = "^".repeat(256);
  input.advisories["1001"].github_advisory_id = "unverified identifier";
  expect(parsePnpmAuditReport(JSON.stringify(input))).toMatchObject({
    advisories: [
      {
        identifier: "1001",
        affectedRange: undefined,
        fix: "unknown",
        findings: [
          {
            version: "1.1.0",
            paths: ["grove-audit-leaf", null, null, null, null, null],
          },
        ],
      },
      { moduleName: "grove-audit-unfixed" },
    ],
  });
});

it.each([
  ["明細がオブジェクトに置き換わる", { findings: {} }],
  ["版ごとの経路が欠ける", { findings: [{ version: "1.1.0" }] }],
  [
    "版が無効",
    { findings: [{ version: "unknown", paths: ["grove-audit-leaf"] }] },
  ],
])("監査の %s 場合は正常な明細だけを表示しない", (_condition, fields) => {
  const input = JSON.parse(reportJson);
  input.advisories["1002"] = { ...input.advisories["1002"], ...fields };
  expect(parsePnpmAuditReport(JSON.stringify(input))).toEqual({
    error: "invalid",
  });
});

it.each(["明細", "版別の検出記録"])(
  "%s だけで上限を超える監査結果を拒否する",
  (record) => {
    const input = JSON.parse(cleanJson);
    const advisory = JSON.parse(reportJson).advisories["1001"];
    const finding = { version: "1.1.0", paths: [] };
    if (record === "明細") {
      input.advisories = Object.fromEntries(
        Array.from({ length: 2001 }, (_, index) => [
          index,
          { ...advisory, findings: [finding] },
        ]),
      );
    } else {
      input.advisories = {
        "1001": {
          ...advisory,
          findings: Array.from({ length: 2000 }, () => finding),
        },
      };
    }
    const text = JSON.stringify(input);
    expect(text.length).toBeLessThan(1024 * 1024);
    expect(parsePnpmAuditReport(text)).toEqual({ error: "tooLarge" });
  },
);
