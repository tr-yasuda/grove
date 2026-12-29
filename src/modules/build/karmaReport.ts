import { Node, parseXmlDocument, type Element } from "slimdom";
import { z } from "zod";

const MAX_JUNIT_RECORDS = 5_000;
const count = z.int().nonnegative();
const reportSummarySchema = z.object({
  status: z.enum(["passed", "testsFailed", "suiteError", "empty", "mismatch"]),
  passed: count,
  failed: count,
  skipped: count,
  errors: count,
  suiteErrors: count,
  countMismatch: z.boolean(),
});
const captureProblemSchema = z.object({
  status: z.enum([
    "invalid",
    "tooLarge",
    "missing",
    "multiple",
    "unsafe",
    "interrupted",
    "unavailable",
    "cleanupFailed",
  ]),
});
export const karmaEvidenceSchema = z.union([
  reportSummarySchema.extend({ runId: z.uuid().optional() }),
  captureProblemSchema,
]);
type ReportSummary = z.infer<typeof reportSummarySchema>;

type KarmaDetail = {
  kind: "failure" | "error" | "skipped";
  type: string;
  message: string;
  trace: string;
};
export type KarmaTest = {
  name: string;
  className: string;
  status: "passed" | "failed" | "error" | "skipped";
  details: KarmaDetail[];
};
export type KarmaCapture =
  | { summary: ReportSummary; tests: KarmaTest[] }
  | { summary: z.infer<typeof captureProblemSchema> };

function safeMarkup(xml: string) {
  // Prevent internal entity expansion before slimdom receives the document.
  const markup = /<(?:!--|!\[CDATA\[|\?|!DOCTYPE)/g;
  for (let match = markup.exec(xml); match; match = markup.exec(xml)) {
    let close: string;
    switch (match[0]) {
      case "<!--":
        close = "-->";
        break;
      case "<![CDATA[":
        close = "]]>";
        break;
      case "<?":
        if (match.index !== 0 || !/^<\?xml\s/u.test(xml)) return false;
        close = "?>";
        break;
      default:
        return false;
    }
    const end = xml.indexOf(close, markup.lastIndex);
    if (end < 0) return false;
    markup.lastIndex = end + close.length;
  }
  return true;
}

function readCount(suite: Element, name: string) {
  const value = suite.getAttribute(name);
  if (value !== null && /^\d+$/u.test(value)) {
    const number = Number(value);
    if (Number.isSafeInteger(number)) return number;
  }
}

function readCase(test: Element): KarmaTest {
  const name = test.getAttribute("name") ?? "";
  const className = test.getAttribute("classname") ?? "";
  const details: KarmaDetail[] = [];
  for (const detail of test.children) {
    const kind = detail.tagName;
    if (
      detail.namespaceURI ||
      (kind !== "failure" && kind !== "error" && kind !== "skipped")
    )
      continue;
    const trace = detail.childNodes
      .filter(
        (node) =>
          node.nodeType === Node.TEXT_NODE ||
          node.nodeType === Node.CDATA_SECTION_NODE,
      )
      .map((node) => node.nodeValue)
      .join("")
      .trim();
    details.push({
      kind,
      type: detail.getAttribute("type") ?? "",
      message: detail.getAttribute("message") ?? "",
      trace,
    });
  }
  const status = details.some(({ kind }) => kind === "error")
    ? "error"
    : details.some(({ kind }) => kind === "failure")
      ? "failed"
      : details.length
        ? "skipped"
        : "passed";
  return { name, className, status, details };
}

export function readKarmaReport(xml: string): KarmaCapture {
  const invalid = { summary: { status: "invalid" } } as const;
  if (!safeMarkup(xml)) return invalid;
  let suite: Element | null;
  try {
    suite = parseXmlDocument(xml).documentElement;
  } catch {
    return invalid;
  }
  if (suite?.tagName !== "testsuite" || suite.namespaceURI) return invalid;
  const reportedTests = readCount(suite, "tests");
  const reportedFailures = readCount(suite, "failures");
  // Karma assigns errors to the browser run, even without any errored case.
  const suiteErrors = readCount(suite, "errors");
  if (
    reportedTests === undefined ||
    reportedFailures === undefined ||
    suiteErrors === undefined
  )
    return invalid;

  const tests: KarmaTest[] = [];
  const counts = { passed: 0, failed: 0, skipped: 0, error: 0 };
  let remaining = MAX_JUNIT_RECORDS;
  for (const child of suite.children) {
    if (child.tagName !== "testcase" || child.namespaceURI) continue;
    const test = readCase(child);
    remaining -= 1 + test.details.length;
    if (remaining < 0) return { summary: { status: "tooLarge" } };
    tests.push(test);
    counts[test.status]++;
  }

  const { passed, failed, skipped, error: errors } = counts;
  const countMismatch =
    reportedTests !== tests.length || reportedFailures !== failed;
  let status: ReportSummary["status"] = "passed";
  if (suiteErrors) status = "suiteError";
  else if (countMismatch) status = "mismatch";
  else if (failed || errors) status = "testsFailed";
  else if (passed === 0) status = "empty";
  return {
    summary: {
      status,
      passed,
      failed,
      skipped,
      errors,
      suiteErrors,
      countMismatch,
    },
    tests,
  };
}
