const detailKinds = [
  "failure",
  "error",
  "skipped",
  "flakyFailure",
  "flakyError",
  "rerunFailure",
  "rerunError",
] as const;

type DetailKind = (typeof detailKinds)[number];
export type JUnitStatus =
  | "passed"
  | "failed"
  | "error"
  | "skipped"
  | "flaky"
  | "todo"
  | "notRun";

export type JUnitTest = {
  name: string;
  className: string;
  status: JUnitStatus;
  details: {
    kind: DetailKind;
    type: string;
    message: string;
    trace: string;
  }[];
};

export type JUnitReportResult =
  | { tests: JUnitTest[]; countMismatch: boolean }
  | { error: "invalid" | "untrustedDeclaration" | "tooLarge" };

const MAX_XML_CODE_UNITS = 1024 * 1024;
const MAX_REPORT_RECORDS = 5_000;
const MAX_SUITE_DEPTH = 32;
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

function caseStatus(
  details: JUnitTest["details"],
  reportedStatus: string | null,
): JUnitStatus {
  // Node.js records a thrown TODO as a failure detail without counting it as a failure.
  const todo = details.some(
    ({ kind, type }) => kind === "skipped" && type === "todo",
  );
  const finalIssue = details.find(
    ({ kind }) => kind === "error" || (kind === "failure" && !todo),
  );
  if (finalIssue) return finalIssue.kind === "failure" ? "failed" : "error";
  const failedRetry = details.find(
    ({ kind }) => kind === "rerunFailure" || kind === "rerunError",
  );
  if (failedRetry)
    return failedRetry.kind === "rerunFailure" ? "failed" : "error";
  if (todo) return "todo";
  if (reportedStatus === "notrun") return "notRun";
  if (details.some(({ kind }) => kind === "skipped")) return "skipped";
  if (
    details.some(({ kind }) => kind === "flakyFailure" || kind === "flakyError")
  )
    return "flaky";
  return "passed";
}

function readCase(
  element: Element,
  suiteName: string,
  remainingRecords: number,
): JUnitTest | undefined {
  if (remainingRecords <= 0) return undefined;
  const details: JUnitTest["details"] = [];
  for (const child of element.children) {
    const kind = detailKinds.find((candidate) => candidate === child.tagName);
    if (!kind) continue;
    if (details.length + 1 >= remainingRecords) return undefined;
    const stackTrace = Array.from(child.children).find(
      (item) => item.tagName === "stackTrace",
    );
    const trace = stackTrace
      ? (stackTrace.textContent ?? "")
      : Array.from(child.childNodes)
          .filter(
            (node) =>
              node.nodeType === Node.TEXT_NODE ||
              node.nodeType === Node.CDATA_SECTION_NODE,
          )
          .map((node) => node.nodeValue)
          .join("");
    details.push({
      kind,
      type: child.getAttribute("type") ?? "",
      message: child.getAttribute("message") ?? "",
      trace: trace.trim(),
    });
  }
  return {
    name: element.getAttribute("name") ?? "",
    className: element.getAttribute("classname") || suiteName,
    status: caseStatus(details, element.getAttribute("status")),
    details,
  };
}

function suiteCountsDiffer(suite: Element, tests: JUnitTest[]) {
  const observed = [
    ["tests", tests.length],
    ["failures", tests.filter(({ status }) => status === "failed").length],
    ["errors", tests.filter(({ status }) => status === "error").length],
    ["skipped", tests.filter(({ status }) => status === "skipped").length],
    ["flakes", tests.filter(({ status }) => status === "flaky").length],
    ["disabled", tests.filter(({ status }) => status === "notRun").length],
  ] as const;
  return observed.some(([field, count]) => {
    const declared = suite.getAttribute(field)?.trim();
    return (
      declared !== undefined &&
      /^\d+$/.test(declared) &&
      Number(declared) !== count
    );
  });
}

export function parseJUnitReport(input: string): JUnitReportResult {
  if (input.length > MAX_XML_CODE_UNITS) return { error: "tooLarge" };
  const text = input.replace(/^\uFEFF/, "");
  const declarationError = checkXmlDeclarations(text);
  if (declarationError) return { error: declarationError };
  const xml = new DOMParser().parseFromString(text, "application/xml");
  const root = xml.documentElement;
  if (
    !root ||
    (root.tagName !== "testsuite" && root.tagName !== "testsuites") ||
    xml.getElementsByTagNameNS(PARSER_ERROR_NAMESPACE, "parsererror").length
  ) {
    return { error: "invalid" };
  }

  const tests: JUnitTest[] = [];
  let remainingRecords = MAX_REPORT_RECORDS;
  let countMismatch = false;
  function readSuite(suite: Element, depth: number): boolean {
    if (depth > MAX_SUITE_DEPTH) return false;
    const firstCase = tests.length;
    const name = suite.getAttribute("name") ?? "";
    for (const child of suite.children) {
      if (child.tagName === "testsuite") {
        if (!readSuite(child, depth + 1)) return false;
      } else if (child.tagName === "testcase") {
        const test = readCase(child, name, remainingRecords);
        if (!test) return false;
        remainingRecords -= 1 + test.details.length;
        tests.push(test);
      }
    }
    countMismatch ||= suiteCountsDiffer(suite, tests.slice(firstCase));
    return true;
  }
  return readSuite(root, 1) ? { tests, countMismatch } : { error: "tooLarge" };
}
