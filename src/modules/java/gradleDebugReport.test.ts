import { expect, test } from "vitest";
import { reportIdentifiesFailedTest } from "./gradleDebugReport.ts";

const query = {
  report: "build/test-results/test/TEST-example.AmountTest.xml",
  reportVersion: "a".repeat(64),
  className: "example.AmountTest",
  method: "negative",
  line: 9,
};
const testCase = (body: string) =>
  `<testcase name="negative()" classname="example.AmountTest">${body}</testcase>`;
const stackFrame = "at example.AmountTest.negative(AmountTest.java:9)";

test("Gradle JUnit の失敗記録から完全修飾されたテストと最初のソース行を照合する", () => {
  const content = testCase(`<error><![CDATA[
    at example.DifferentTest.negative(AmountTest.java:9)
    at application/other/example.AmountTest.negative(AmountTest.java:9)
  ]]></error>`);
  expect(
    reportIdentifiesFailedTest(
      `<?xml version="1.0"?><testsuite>${content}</testsuite>`,
      query,
    ),
  ).toBe(true);
  expect(
    reportIdentifiesFailedTest(
      `<testsuite>${testCase(`<failure>at example.AmountTest.negative(AmountTest.java:8)\n${stackFrame}</failure>`)}</testsuite>`,
      query,
    ),
  ).toBe(false);
});

test("不正 XML、重複、成功、別の名前空間やクラスの記録をデバッグ対象にしない", () => {
  const valid = testCase(`<failure>${stackFrame}</failure>`);
  for (const report of [
    "<testsuite><testcase></testsuite>",
    `<!DOCTYPE testsuite SYSTEM "file:///outside.dtd"><testsuite>${valid}</testsuite>`,
    `<testsuites>${valid}</testsuites>`,
    `<testsuite xmlns="urn:additional">${valid}</testsuite>`,
    `<testsuite>${valid}${valid}</testsuite>`,
    `<testsuite>${testCase("")}</testsuite>`,
    `<testsuite>${testCase(`<skipped/>${stackFrame}`)}</testsuite>`,
    `<testsuite>${valid.replace('classname="example.AmountTest"', 'classname="other.AmountTest"')}</testsuite>`,
    `<testsuite>${testCase("<failure>at other.AmountTest.negative(AmountTest.java:9)</failure>")}</testsuite>`,
    `<testsuite>${testCase("<failure>at example.AmountTest.negative(WrongSource.java:9)</failure>")}</testsuite>`,
  ])
    expect(reportIdentifiesFailedTest(report, query)).toBe(false);
});
