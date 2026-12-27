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
