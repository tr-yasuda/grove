import { parseJaCoCoXml, type JaCoCoXmlError } from "./jacocoXml.ts";
import { formatLineRanges } from "./lineRanges.ts";

export type JaCoCoBranchLine = { line: number; covered: number; total: number };

type JaCoCoGroup = { name: string; position: number };

export type JaCoCoFile = {
  path: string;
  groupPath: readonly JaCoCoGroup[];
  lineCount: number;
  missedCount: number;
  missedRanges: string[];
  partialCount: number;
  partialRanges: string[];
  branches: JaCoCoBranchLine[];
};

const INVALID_REPORT = { error: "invalid" } as const;
const REPORT_TOO_LARGE = { error: "tooLarge" } as const;
const MAX_GROUP_DEPTH = 32;
// A report may repeat one group name on every visible source-file row.
const MAX_REPORT_LABEL_CODE_UNITS = 4096;

function nonnegativeInteger(value: string): number | undefined {
  if (!/^\d+$/.test(value)) return;
  const number = Number(value);
  if (Number.isSafeInteger(number)) return number;
}

function parseSourceCoverage(
  path: string,
  groupPath: readonly JaCoCoGroup[],
  source: Element,
): JaCoCoFile | undefined {
  const seenLines = new Set<number>();
  const missed: number[] = [];
  const partial: number[] = [];
  const branches: JaCoCoBranchLine[] = [];
  // JaCoCo's LINE counter counts a line as covered once one of its instructions executes.
  const instructionLines = { missed: 0, covered: 0 };
  let declaredLines: typeof instructionLines | undefined;
  let lineCount = 0;
  for (
    let element = source.firstElementChild;
    element;
    element = element.nextElementSibling
  ) {
    if (element.namespaceURI !== null) return;
    if (element.tagName === "counter") {
      if (element.getAttribute("type") !== "LINE") continue;
      if (declaredLines) return;
      const missed = nonnegativeInteger(element.getAttribute("missed") ?? "");
      const covered = nonnegativeInteger(element.getAttribute("covered") ?? "");
      if (missed === undefined || covered === undefined) return;
      declaredLines = { missed, covered };
      continue;
    }
    if (element.tagName !== "line" || element.childElementCount) return;
    const line = nonnegativeInteger(element.getAttribute("nr") ?? "");
    const missedInstructions = nonnegativeInteger(
      element.getAttribute("mi") ?? "0",
    );
    const coveredInstructions = nonnegativeInteger(
      element.getAttribute("ci") ?? "0",
    );
    const missedBranches = nonnegativeInteger(
      element.getAttribute("mb") ?? "0",
    );
    const coveredBranches = nonnegativeInteger(
      element.getAttribute("cb") ?? "0",
    );
    if (
      line === undefined ||
      seenLines.has(line) ||
      missedInstructions === undefined ||
      coveredInstructions === undefined ||
      missedBranches === undefined ||
      coveredBranches === undefined
    )
      return;
    seenLines.add(line);
    if (coveredInstructions > 0) instructionLines.covered++;
    else if (missedInstructions > 0) instructionLines.missed++;
    const hasMissed = missedInstructions > 0 || missedBranches > 0;
    const hasCovered = coveredInstructions > 0 || coveredBranches > 0;
    const branchTotal = missedBranches + coveredBranches;
    if (!Number.isSafeInteger(branchTotal)) return;
    if (hasMissed || hasCovered) lineCount++;
    if (hasMissed) (hasCovered ? partial : missed).push(line);
    if (branchTotal)
      branches.push({ line, covered: coveredBranches, total: branchTotal });
  }
  if (
    declaredLines &&
    (declaredLines.missed !== instructionLines.missed ||
      declaredLines.covered !== instructionLines.covered)
  )
    return;
  return {
    path,
    groupPath,
    lineCount,
    missedCount: missed.length,
    missedRanges: formatLineRanges(missed),
    partialCount: partial.length,
    partialRanges: formatLineRanges(partial),
    branches: branches.sort((left, right) => left.line - right.line),
  };
}

function isPathSegment(name: string) {
  return (
    !!name.trim() && name !== "." && name !== ".." && !/[\\/\p{Cc}]/u.test(name)
  );
}

function appendPackageCoverage(
  packageElement: Element,
  groupPath: readonly JaCoCoGroup[],
  files: JaCoCoFile[],
  seenPaths: Set<string>,
): JaCoCoXmlError | undefined {
  const packageName = packageElement.getAttribute("name");
  if (
    packageName === null ||
    (packageName && !packageName.split("/").every(isPathSegment))
  )
    return INVALID_REPORT;

  for (const source of packageElement.children) {
    if (source.namespaceURI !== null) return INVALID_REPORT;
    if (source.tagName === "class" || source.tagName === "counter") continue;
    if (source.tagName !== "sourcefile") return INVALID_REPORT;
    const name = source.getAttribute("name");
    if (!name || !isPathSegment(name)) return INVALID_REPORT;
    const path = packageName ? `${packageName}/${name}` : name;
    if (path.length > MAX_REPORT_LABEL_CODE_UNITS) return REPORT_TOO_LARGE;
    if (seenPaths.has(path)) return INVALID_REPORT;
    const file = parseSourceCoverage(path, groupPath, source);
    if (!file) return INVALID_REPORT;
    seenPaths.add(path);
    files.push(file);
  }
}

function appendGroupCoverage(
  container: Element,
  groupPath: readonly JaCoCoGroup[],
  files: JaCoCoFile[],
): JaCoCoXmlError | undefined {
  if (groupPath.length > MAX_GROUP_DEPTH) return REPORT_TOO_LARGE;

  const seenPaths = new Set<string>();
  let groupPosition = 0;
  for (const node of container.children) {
    if (node.namespaceURI !== null) return INVALID_REPORT;
    if (node.tagName === "counter" || node.tagName === "sessioninfo") continue;
    if (node.tagName === "package") {
      const error = appendPackageCoverage(node, groupPath, files, seenPaths);
      if (error) return error;
    } else if (node.tagName === "group") {
      const name = node.getAttribute("name");
      if (name === null || /\p{Cc}/u.test(name)) return INVALID_REPORT;
      if (name.length > MAX_REPORT_LABEL_CODE_UNITS) return REPORT_TOO_LARGE;
      const group = { name, position: ++groupPosition };
      const error = appendGroupCoverage(node, [...groupPath, group], files);
      if (error) return error;
    } else {
      return INVALID_REPORT;
    }
  }
}

export function parseJaCoCo(
  input: string,
): { files: JaCoCoFile[] } | JaCoCoXmlError {
  const xml = parseJaCoCoXml(input);
  if ("error" in xml) return xml;
  const report = xml.documentElement;
  if (
    report.tagName !== "report" ||
    report.namespaceURI !== null ||
    !report.hasAttribute("name")
  ) {
    return INVALID_REPORT;
  }

  const files: JaCoCoFile[] = [];
  return appendGroupCoverage(report, [], files) ?? { files };
}
