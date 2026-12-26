export type TestNgStatus =
  | "passed"
  | "failed"
  | "skipped"
  | "retried"
  | "toleratedFailure";

type TestNgMethod = {
  name: string;
  className: string;
  suiteName: string;
  contextName: string;
  instanceName: string;
  configuration: boolean;
  status: TestNgStatus;
  parameters: { index: string; value: string | null }[];
  details: {
    kind: "exception";
    type: string;
    message: string;
    trace: string;
  }[];
};

function methodStatus(method: Element): TestNgStatus | undefined {
  switch (method.getAttribute("status")) {
    case "PASS":
      return "passed";
    case "FAIL":
      return "failed";
    case "SKIP":
      return method.getAttribute("retried") === "true" ? "retried" : "skipped";
    case "SUCCESS_PERCENTAGE_FAILURE":
      return "toleratedFailure";
  }
}

function childText(element: Element, name: string) {
  return element.querySelector(`:scope > ${name}`)?.textContent?.trim() ?? "";
}

function argumentValue(element: Element | null): string | null {
  if (!element) return "";
  if (element.getAttribute("is-null") === "true") return null;
  // XMLReporter indents around CDATA. The CDATA itself preserves the value's spaces.
  const segments = Array.from(element.childNodes).filter(
    (node) => node.nodeType === Node.CDATA_SECTION_NODE,
  );
  return segments.length
    ? segments.map((node) => node.nodeValue).join("")
    : (element.textContent ?? "");
}

function reportCount(root: Element, field: string) {
  const text = root.getAttribute(field)?.trim();
  if (!text || !/^\d+$/.test(text)) return undefined;
  const value = Number(text);
  if (Number.isSafeInteger(value)) return value;
}

export type TestNgReport = {
  format: "testng";
  tests: TestNgMethod[];
  countMismatch: boolean;
  ignored: number;
};

export function parseTestNgReport(
  root: Element,
  recordLimit: number,
): TestNgReport | { error: "fragmented" | "invalid" | "tooLarge" } {
  if (root.querySelector(":scope > suite[url], :scope > suite > test[url]")) {
    return { error: "fragmented" };
  }

  const tests: TestNgMethod[] = [];
  let remainingRecords = recordLimit;
  const counts = { passed: 0, failed: 0, skipped: 0, retried: 0 };
  for (const method of root.querySelectorAll(
    ":scope > suite > test > class > test-method",
  )) {
    const status = methodStatus(method);
    if (!status) return { error: "invalid" };
    const configuration = method.getAttribute("is-config") === "true";
    const testClass = method.parentElement;
    const context = testClass?.parentElement;
    const className = testClass?.getAttribute("name") ?? "";
    const packageName = testClass?.getAttribute("package");
    const details: TestNgMethod["details"] = [];
    const parameters: TestNgMethod["parameters"] = [];
    const exceptions = method.querySelectorAll(":scope > exception");
    const inputParameters = method.querySelectorAll(":scope > params > param");
    remainingRecords -= 1 + exceptions.length + inputParameters.length;
    if (remainingRecords < 0) return { error: "tooLarge" };
    for (const exception of exceptions) {
      details.push({
        kind: "exception",
        type: exception.getAttribute("class") ?? "",
        message: childText(exception, "message"),
        trace:
          childText(exception, "full-stacktrace") ||
          childText(exception, "short-stacktrace"),
      });
    }
    for (const param of inputParameters) {
      const value = param.querySelector(":scope > value");
      parameters.push({
        index: param.getAttribute("index") ?? String(parameters.length),
        value: argumentValue(value),
      });
    }
    tests.push({
      name: method.getAttribute("name") ?? "",
      className:
        packageName && packageName !== "[default]"
          ? `${packageName}.${className}`
          : className,
      suiteName: context?.parentElement?.getAttribute("name") ?? "",
      contextName: context?.getAttribute("name") ?? "",
      instanceName: method.getAttribute("test-instance-name") ?? "",
      configuration,
      status,
      parameters,
      details,
    });
    if (!configuration && status !== "toleratedFailure") counts[status]++;
  }
  const ignored = reportCount(root, "ignored") ?? 0;
  // XMLReporter adds ignored methods to total without writing their details.
  const { passed, failed, skipped, retried } = counts;
  const observed = {
    passed,
    failed,
    skipped,
    retried,
    total: passed + failed + skipped + retried + ignored,
  };
  const countMismatch = Object.entries(observed).some(([field, count]) => {
    const declared = reportCount(root, field);
    return declared !== undefined && declared !== count;
  });
  return { format: "testng", tests, countMismatch, ignored };
}
