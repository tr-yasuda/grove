// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { parseXmlTestReport } from "./parseTestReport.ts";

it("設定・データ行・再試行前・通常のスキップ・許容された失敗を区別する", () => {
  const result = parseXmlTestReport(`
    <testng-results total="6" passed="1" failed="1" skipped="1" retried="1" ignored="2">
      <suite name="Invoices"><test name="Validation">
        <class name="InvoiceTest" package="example">
          <test-method name="connect" is-config="true" status="FAIL"/>
          <test-method name="accepts" status="SKIP" retried="true">
            <params><param index="0"><value>
              <![CDATA[ retail ]]>
            </value></param></params>
            <exception class="TemporaryError"><short-stacktrace><![CDATA[at InvoiceTest.java:12]]></short-stacktrace></exception>
          </test-method>
          <test-method name="accepts" status="PASS">
            <params><param index="0"><value>
              <![CDATA[ retail ]]>
            </value></param></params>
          </test-method>
          <test-method name="accepts" status="FAIL">
            <params><param index="0"><value is-null="true"/></param><param index="1"><value><![CDATA[]]></value></param></params>
          </test-method>
          <test-method name="accepts" status="SKIP"/>
          <test-method name="rounds" status="SUCCESS_PERCENTAGE_FAILURE"/>
        </class>
      </test></suite>
    </testng-results>
  `);
  expect(result).toMatchObject({
    format: "testng",
    countMismatch: false,
    ignored: 2,
    tests: [
      { name: "connect", configuration: true, status: "failed" },
      {
        name: "accepts",
        className: "example.InvoiceTest",
        suiteName: "Invoices",
        contextName: "Validation",
        configuration: false,
        status: "retried",
        parameters: [{ index: "0", value: " retail " }],
        details: [{ type: "TemporaryError", trace: "at InvoiceTest.java:12" }],
      },
      {
        name: "accepts",
        status: "passed",
        parameters: [{ index: "0", value: " retail " }],
      },
      {
        name: "accepts",
        status: "failed",
        parameters: [
          { index: "0", value: null },
          { index: "1", value: "" },
        ],
      },
      { name: "accepts", status: "skipped" },
      { name: "rounds", status: "toleratedFailure" },
    ],
  });
});

it.each([
  '<suite url="../../outside.xml"/>',
  '<suite><test url="https://example.invalid/test.xml"/></suite>',
])("分割レポートを正常な空のレポートとして扱わない (%s)", (reference) => {
  expect(
    parseXmlTestReport(`<testng-results>${reference}</testng-results>`),
  ).toEqual({
    error: "fragmented",
  });
});

it.each([
  '<!DOCTYPE testng-results SYSTEM "https://example.invalid/report.dtd">',
  '<?xml-stylesheet href="https://example.invalid/report.xsl"?>',
])("外部の宣言をDOMパースの前に拒否する (%s)", (declaration) => {
  const parseFromString = vi.spyOn(DOMParser.prototype, "parseFromString");
  try {
    expect(parseXmlTestReport(`${declaration}<testng-results/>`)).toEqual({
      error: "untrustedDeclaration",
    });
    expect(parseFromString).not.toHaveBeenCalled();
  } finally {
    parseFromString.mockRestore();
  }
});

it("上限を超えるTestNGの明細を拒否し、途中までの成功を表示しない", () => {
  const input = '<test-method name="x" status="PASS"/>'.repeat(5001);
  expect(
    parseXmlTestReport(
      `<testng-results><suite><test><class>${input}</class></test></suite></testng-results>`,
    ),
  ).toEqual({ error: "tooLarge" });
});

it("明細に含まれない失敗を集計から合成せず、件数の違いを示す", () => {
  expect(
    parseXmlTestReport(`<testng-results total="3" failed="1" passed="1" skipped="1">
    <suite><test><class><test-method name="daily" status="PASS"/></class></test></suite>
  </testng-results>`),
  ).toMatchObject({
    format: "testng",
    countMismatch: true,
    tests: [{ name: "daily", status: "passed" }],
  });
});

it("不明な結果を成功にせず、TestNGの設定ファイルと途中の結果を拒否する", () => {
  for (const input of [
    '<suite><test><classes><class name="example.InvoiceTest"/></classes></test></suite>',
    "<testng-results><suite>",
    '<testng-results><suite><test><class><test-method status="UNKNOWN"/></class></test></suite></testng-results>',
  ]) {
    expect(parseXmlTestReport(input)).toEqual({ error: "invalid" });
  }
});

it("属性が省略された明細も保持し、フルスタックと引数の内容を読める", () => {
  const result =
    parseXmlTestReport(`<testng-results ignored="9007199254740992" passed="unknown" failed=" 1 " total="1">
    <suite><test><class package="[default]">
      <test-method status="FAIL" test-instance-name="instance 2">
        <params><param/><param><value>  due &amp; payable  </value></param></params>
        <exception>
          <message>  failed to load  </message>
          <full-stacktrace>java.lang.Exception: failed\n  at Runner.run(Runner.java:9)</full-stacktrace>
          <short-stacktrace>summary only</short-stacktrace>
        </exception>
      </test-method>
    </class></test></suite>
  </testng-results>`);
  expect(result).toEqual({
    format: "testng",
    countMismatch: false,
    ignored: 0,
    tests: [
      {
        name: "",
        className: "",
        suiteName: "",
        contextName: "",
        instanceName: "instance 2",
        configuration: false,
        status: "failed",
        parameters: [
          { index: "0", value: "" },
          { index: "1", value: "  due & payable  " },
        ],
        details: [
          {
            kind: "exception",
            type: "",
            message: "failed to load",
            trace:
              "java.lang.Exception: failed\n  at Runner.run(Runner.java:9)",
          },
        ],
      },
    ],
  });
});
