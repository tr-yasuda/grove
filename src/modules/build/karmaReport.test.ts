import { expect, test } from "vitest";
import { readKarmaReport } from "./karmaReport.ts";

test("Karma のブラウザー障害と未報告ケースを両方知らせる", () => {
  expect(
    readKarmaReport(
      '<testsuite name="Chrome Headless" tests="3" failures="0" errors="1"><testcase name="ran"/><system-out>Disconnected</system-out></testsuite>',
    ),
  ).toMatchObject({
    summary: {
      status: "suiteError",
      passed: 1,
      suiteErrors: 1,
      countMismatch: true,
    },
  });
});

test("テスト0件とすべてスキップを成功と数えない", () => {
  expect(
    readKarmaReport(
      '<testsuite name="Chrome Headless" tests="0" failures="0" errors="0"/>',
    ),
  ).toMatchObject({ summary: { status: "empty", passed: 0, skipped: 0 } });
  expect(
    readKarmaReport(
      '<testsuite name="Chrome Headless" tests="1" failures="0" errors="0"><testcase name="later"><skipped/></testcase></testsuite>',
    ),
  ).toMatchObject({ summary: { status: "empty", passed: 0, skipped: 1 } });
});

test("明細に失敗がなくても件数が合わないレポートを成功と数えない", () => {
  expect(
    readKarmaReport(
      '<testsuite name="Chrome Headless" tests="1" failures="1" errors="0"><testcase name="reported"/></testsuite>',
    ),
  ).toMatchObject({ summary: { status: "mismatch", countMismatch: true } });
});

test("レポートの表示には明細のメッセージが残り、環境と標準出力は残らない", () => {
  const result = readKarmaReport(`<?xml version="1.0"?>
    <testsuite tests="1" failures="1" errors="0" hostname="PRIVATE-HOST">
      <testcase name="rejects &amp; retries" classname="Invoice">
        <failure message="値が &lt; 1"><![CDATA[Expected 2. <![example>]]></failure>
      </testcase>
      <properties><property name="browser.fullName" value="PRIVATE-ENV"/></properties>
      <system-out>PRIVATE-OUTPUT</system-out>
    </testsuite>`);
  expect(result).toMatchObject({
    summary: {
      status: "testsFailed",
      passed: 0,
      failed: 1,
      countMismatch: false,
    },
    tests: [
      {
        name: "rejects & retries",
        className: "Invoice",
        status: "failed",
        details: [
          {
            kind: "failure",
            message: "値が < 1",
            trace: "Expected 2. <![example>",
          },
        ],
      },
    ],
  });
  expect(JSON.stringify(result)).not.toContain("PRIVATE-");
});

test.each([
  '<testsuite tests="0" failures="0" errors="0">',
  '<testsuite tests="0" failures="0" errors="0"/>trailing',
  '<testsuite tests="0" failures="0" errors="0"/><testsuite/>',
  '<testsuite xmlns="urn:other" tests="0" failures="0" errors="0"/>',
  '<testsuite tests="-1" failures="0" errors="0"/>',
  '<testsuite tests="1" failures="0"/>',
  '<!DOCTYPE testsuite SYSTEM "file:///should-never-read"><testsuite tests="0" failures="0" errors="0"/>',
  '<?xml-stylesheet href="local.xsl"?><testsuite tests="0" failures="0" errors="0"/>',
  '<unitTest version="1"/>',
])("途中の XML・異なる形式・外部宣言は取り込まない（%s）", (xml) => {
  expect(readKarmaReport(xml)).toEqual({ summary: { status: "invalid" } });
});

test("レポートに含まれる明細数を制限する", () => {
  const cases = '<testcase name="case"/>'.repeat(5001);
  expect(
    readKarmaReport(
      `<testsuite tests="5001" failures="0" errors="0">${cases}</testsuite>`,
    ),
  ).toEqual({ summary: { status: "tooLarge" } });
});

test("通常の XML コメントは読めるが、途中で切れたコメントは拒否する", () => {
  const xml =
    '<testsuite tests="1" failures="0" errors="0"><testcase name="works"/></testsuite>';
  expect(readKarmaReport("<!-- test report -->" + xml)).toMatchObject({
    summary: { status: "passed", passed: 1 },
  });
  expect(readKarmaReport(xml + "<!-- partial")).toEqual({
    summary: { status: "invalid" },
  });
});

test("名前空間の異なる拡張を失敗明細として扱わず、ケース単位のエラーは表示する", () => {
  expect(
    readKarmaReport(`<testsuite tests="2" failures="0" errors="0">
    <testcase name="works" classname="Invoice" xmlns:ext="urn:other"><ext:failure>ignored</ext:failure></testcase>
    <testcase name="throws" classname="Invoice"><error type="TypeError" message="missing">  at script.js:2  </error></testcase>
  </testsuite>`),
  ).toMatchObject({
    summary: {
      status: "testsFailed",
      passed: 1,
      failed: 0,
      errors: 1,
      suiteErrors: 0,
    },
    tests: [
      { name: "works", className: "Invoice", status: "passed", details: [] },
      {
        name: "throws",
        className: "Invoice",
        status: "error",
        details: [
          {
            kind: "error",
            type: "TypeError",
            message: "missing",
            trace: "at script.js:2",
          },
        ],
      },
    ],
  });
});
