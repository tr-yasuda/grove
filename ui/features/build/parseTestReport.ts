import { parseJUnitReport, type JUnitReport } from "./junit.ts";
import { parseTestNgReport, type TestNgReport } from "./testng.ts";

export type XmlTestReportData = JUnitReport | TestNgReport;

export type XmlTestReportResult =
  | XmlTestReportData
  | { error: "invalid" | "untrustedDeclaration" | "tooLarge" | "fragmented" };

const MAX_XML_CODE_UNITS = 1024 * 1024;
const MAX_REPORT_RECORDS = 5_000;
const PARSER_ERROR_NAMESPACE =
  "http://www.mozilla.org/newlayout/xml/parsererror.xml";

function checkXmlDeclarations(text: string) {
  // Internal entities expand during DOM parsing, so reject their declarations before parsing.
  const markup = /<(?:!--|!\[CDATA\[|\?|!DOCTYPE)/g;
  for (let match = markup.exec(text); match; match = markup.exec(text)) {
    if (match[0] === "<!DOCTYPE") return "untrustedDeclaration";
    const endMarker =
      match[0] === "<!--" ? "-->" : match[0] === "<![CDATA[" ? "]]>" : "?>";
    if (endMarker === "?>" && !(match.index === 0 && /^<\?xml\s/.test(text))) {
      return "untrustedDeclaration";
    }
    const end = text.indexOf(endMarker, markup.lastIndex);
    if (end < 0) return "invalid";
    markup.lastIndex = end + endMarker.length;
  }
}

export function parseXmlTestReport(input: string): XmlTestReportResult {
  if (input.length > MAX_XML_CODE_UNITS) return { error: "tooLarge" };
  const text = input.replace(/^\uFEFF/, "");
  const declarationError = checkXmlDeclarations(text);
  if (declarationError) return { error: declarationError };
  const xml = new DOMParser().parseFromString(text, "application/xml");
  const root = xml.documentElement;
  if (
    !root ||
    xml.getElementsByTagNameNS(PARSER_ERROR_NAMESPACE, "parsererror").length
  ) {
    return { error: "invalid" };
  }
  if (root.tagName === "testng-results") {
    return parseTestNgReport(root, MAX_REPORT_RECORDS);
  }
  if (root.tagName === "testsuite" || root.tagName === "testsuites") {
    return parseJUnitReport(root, MAX_REPORT_RECORDS);
  }
  return { error: "invalid" };
}
