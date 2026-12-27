// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { parseXmlTestReport } from "./parseTestReport.ts";

it("JUnit XMLの失敗・エラー・スキップと再試行を区別する", () => {
  const report = parseXmlTestReport(`<testsuites>
    <testsuite name="example.TotalsTest">
      <testcase name="calculates totals" classname="example.TotalsTest"/>
      <testcase name="rejects negatives">
        <failure message="expected 0 &amp; above" type="AssertionError"><![CDATA[at TotalsTest.java:24]]></failure>
        <rerunError message="timeout"><stackTrace>at RemoteTest.java:12</stackTrace></rerunError>
      </testcase>
      <testcase name="missing rate"><error type="IllegalStateException">rate unavailable</error></testcase>
      <testcase name="refreshes rates"><skipped message="offline"/></testcase>
      <testcase name="loads rates">
        <flakyFailure message="previous attempt"><stackTrace>at RateTest.java:8</stackTrace><system-err>unrelated output</system-err></flakyFailure>
      </testcase>
    </testsuite>
  </testsuites>`);
  expect(report).toMatchObject({
    tests: [
      {
        name: "calculates totals",
        className: "example.TotalsTest",
        status: "passed",
      },
      {
        name: "rejects negatives",
        className: "example.TotalsTest",
        status: "failed",
        details: [
          {
            kind: "failure",
            message: "expected 0 & above",
            type: "AssertionError",
            trace: "at TotalsTest.java:24",
          },
          {
            kind: "rerunError",
            message: "timeout",
            trace: "at RemoteTest.java:12",
          },
        ],
      },
      {
        name: "missing rate",
        status: "error",
        details: [{ kind: "error", trace: "rate unavailable" }],
      },
      {
        name: "refreshes rates",
        status: "skipped",
        details: [{ kind: "skipped", message: "offline" }],
      },
      {
        name: "loads rates",
        status: "flaky",
        details: [{ kind: "flakyFailure", trace: "at RateTest.java:8" }],
      },
    ],
  });
});

it("DOCTYPEをパースする前に拒否し、例外内の同じ字面は表示する", () => {
  const parseFromString = vi.spyOn(DOMParser.prototype, "parseFromString");
  try {
    const external =
      '<!DOCTYPE testsuite SYSTEM "https://example.invalid/report.dtd"><testsuite/>';
    expect(parseXmlTestReport(external)).toEqual({
      error: "untrustedDeclaration",
    });
    expect(parseFromString).not.toHaveBeenCalled();
    expect(
      parseXmlTestReport(`<testsuite>
      <!-- <!DOCTYPE test> -->
      <testcase name="source"><failure><![CDATA[<!DOCTYPE test>]]></failure></testcase>
    </testsuite>`),
    ).toMatchObject({ tests: [{ details: [{ trace: "<!DOCTYPE test>" }] }] });
  } finally {
    parseFromString.mockRestore();
  }
});

it("XMLが途中で切れた場合とJUnit XML以外のファイルを拒否する", () => {
  expect(
    parseXmlTestReport('<testsuite><testcase name="not completed"/>'),
  ).toEqual({
    error: "invalid",
  });
  expect(
    parseXmlTestReport(
      '<coverage><testcase name="not a test report"/></coverage>',
    ),
  ).toEqual({
    error: "invalid",
  });
});

it("パース前の容量と読み込むテストケース・例外の件数を制限する", () => {
  const input = `<testsuite><!--${"a".repeat(1024 * 1024)}--></testsuite>`;
  const parseFromString = vi.spyOn(DOMParser.prototype, "parseFromString");
  try {
    expect(parseXmlTestReport(input)).toEqual({ error: "tooLarge" });
    expect(parseFromString).not.toHaveBeenCalled();
  } finally {
    parseFromString.mockRestore();
  }
  expect(
    parseXmlTestReport(
      `<testsuite>${'<testcase name="case"><failure/></testcase>'.repeat(2501)}</testsuite>`,
    ),
  ).toEqual({ error: "tooLarge" });
});

it("集計上のエラーに対応するケースがないことを保持する", () => {
  expect(
    parseXmlTestReport(`<testsuites tests="2" errors="1">
      <testsuite name="Example" tests="2" errors="1"><testcase name="recorded test"/></testsuite>
    </testsuites>`),
  ).toMatchObject({ countMismatch: true, tests: [{ name: "recorded test" }] });
});

it.each([
  ["<flakyFailure/>", "flaky", 1, 0],
  ["<failure/><rerunFailure/>", "failed", 2, 0],
  ["<flakyFailure/><skipped/>", "skipped", 1, 1],
])(
  "Gradleの試行単位の集計との件数差を保持する (%s)",
  (details, status, failures, skipped) => {
    expect(
      parseXmlTestReport(`<testsuite name="Example" tests="2" failures="${failures}" skipped="${skipped}">
      <testcase name="recorded test">${details}</testcase>
    </testsuite>`),
    ).toMatchObject({ countMismatch: true, tests: [{ status }] });
  },
);

it("Node.jsのTODOに併記された例外を保持し、TODOを失敗に数えない", () => {
  const report = parseXmlTestReport(`<testsuites>
    <testcase name="planned" classname="test" failure="planned failure">
      <skipped type="todo" message="waiting for fix"/>
      <failure type="testCodeFailure" message="planned failure">at todo.test.mjs:2:60</failure>
    </testcase>
    <testcase name="failed" classname="test">
      <skipped type="skipped"/>
      <failure message="ordinary failure"/>
    </testcase>
  </testsuites>`);
  expect(report).toMatchObject({
    tests: [
      {
        name: "planned",
        status: "todo",
        details: [
          { kind: "skipped", type: "todo", message: "waiting for fix" },
          {
            kind: "failure",
            type: "testCodeFailure",
            message: "planned failure",
            trace: "at todo.test.mjs:2:60",
          },
        ],
      },
      { name: "failed", status: "failed" },
    ],
  });
});

it("GoogleTestで無効にした未実行のテストを成功に数えない", () => {
  const report =
    parseXmlTestReport(`<testsuites tests="2" failures="0" disabled="1" errors="0">
    <testsuite name="SuccessfulTest" tests="1" failures="0" disabled="0" skipped="0" errors="0">
      <testcase name="Succeeds" status="run" result="completed" classname="SuccessfulTest"/>
    </testsuite>
    <testsuite name="DisabledTest" tests="1" failures="0" disabled="1" skipped="0" errors="0">
      <testcase name="DISABLED_test_not_run" status="notrun" result="suppressed" classname="DisabledTest"/>
    </testsuite>
  </testsuites>`);
  expect(report).toMatchObject({
    countMismatch: false,
    tests: [
      { name: "Succeeds", status: "passed" },
      { name: "DISABLED_test_not_run", status: "notRun", details: [] },
    ],
  });
});

it("再試行だけが記録された失敗とエラーを別々に数え、成功した再試行と区別する", () => {
  expect(
    parseXmlTestReport(`<testsuite tests=" 3 " flakes="1" errors="1" failures="1">
    <properties><property name="generator" value="Surefire"/></properties>
    <testcase name="fails again">
      <system-out>setup output</system-out>
      <rerunFailure>assertion<context>irrelevant</context><![CDATA[ at test:1]]></rerunFailure>
    </testcase>
    <testcase name="throws again"><rerunError><stackTrace/></rerunError></testcase>
    <testcase name="recovers"><flakyError message="transient"/></testcase>
  </testsuite>`),
  ).toEqual({
    format: "junit",
    countMismatch: false,
    tests: [
      {
        name: "fails again",
        className: "",
        status: "failed",
        details: [
          {
            kind: "rerunFailure",
            type: "",
            message: "",
            trace: "assertion at test:1",
          },
        ],
      },
      {
        name: "throws again",
        className: "",
        status: "error",
        details: [{ kind: "rerunError", type: "", message: "", trace: "" }],
      },
      {
        name: "recovers",
        className: "",
        status: "flaky",
        details: [
          { kind: "flakyError", type: "", message: "transient", trace: "" },
        ],
      },
    ],
  });
});

it("件数欄を出力できなかったテスト実行でも記録済みの明細を読める", () => {
  expect(
    parseXmlTestReport('<testsuite tests="unknown"><testcase/></testsuite>'),
  ).toEqual({
    format: "junit",
    countMismatch: false,
    tests: [{ name: "", className: "", status: "passed", details: [] }],
  });
});

it("失敗明細のないテストが件数上限を超えた場合も部分結果を返さない", () => {
  const cases = '<testcase name="runs"/>'.repeat(5000);
  const result = parseXmlTestReport(`<testsuite>${cases}</testsuite>`);
  expect(result).toMatchObject({ countMismatch: false });
  expect(result).toHaveProperty("tests.length", 5000);
  expect(
    parseXmlTestReport(
      `<testsuite>${cases}<testcase name="extra"/></testsuite>`,
    ),
  ).toEqual({ error: "tooLarge" });
  expect(
    parseXmlTestReport(
      `<testsuite>${cases.slice(0, -'<testcase name="runs"/>'.length)}<testcase name="last"><failure/></testcase></testsuite>`,
    ),
  ).toEqual({ error: "tooLarge" });
});

it("深く入れ子になったテストスイートを再帰上限で拒否する", () => {
  const nested = (depth: number) =>
    "<testsuite>".repeat(depth) +
    '<testcase name="nested"/>' +
    "</testsuite>".repeat(depth);
  expect(parseXmlTestReport(nested(32))).toMatchObject({
    tests: [{ name: "nested" }],
  });
  expect(parseXmlTestReport(nested(33))).toEqual({ error: "tooLarge" });
});

it("閉じられていない CDATA を DOM に渡す前に拒否する", () => {
  const parse = vi.spyOn(DOMParser.prototype, "parseFromString");
  try {
    expect(parseXmlTestReport("<testsuite><![CDATA[incomplete")).toEqual({
      error: "invalid",
    });
    expect(parse).not.toHaveBeenCalled();
  } finally {
    parse.mockRestore();
  }
});
