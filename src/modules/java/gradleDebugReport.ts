import { parseXmlDocument } from "slimdom";
import type { GradleDebugQuery } from "./gradleDebugContract.ts";

const MAX_TRACE_UNITS = 256 * 1024;

export function reportIdentifiesFailedTest(
  xml: string,
  query: GradleDebugQuery,
) {
  if (xml.includes("<!DOCTYPE")) return false;
  let suite;
  try {
    suite = parseXmlDocument(xml).documentElement;
  } catch {
    return false;
  }
  if (suite?.tagName !== "testsuite" || suite.namespaceURI) return false;
  const selected = Array.from(suite.children).filter((test) => {
    const name = test.getAttribute("name");
    return (
      test.tagName === "testcase" &&
      !test.namespaceURI &&
      test.getAttribute("classname") === query.className &&
      (name === query.method || name === query.method + "()")
    );
  });
  if (selected.length !== 1) return false;
  const declaredName = query.className + "." + query.method;
  const sourceName =
    query.className.split(".").at(-1)?.split("$", 1)[0] + ".java";
  for (const detail of Array.from(selected[0].children)) {
    if (
      detail.namespaceURI ||
      (detail.tagName !== "failure" && detail.tagName !== "error")
    )
      continue;
    const trace = (detail.textContent ?? "").slice(0, MAX_TRACE_UNITS);
    for (const [, member, file, line] of trace.matchAll(
      /^[ \t]*at[ \t]+([^\s()]+)\(([^/\\:\r\n]+\.java):([0-9]+)\)[ \t]*$/gm,
    )) {
      if (member.split("/").at(-1) === declaredName && file === sourceName) {
        if (Number(line) === query.line) return true;
        break;
      }
    }
  }
  return false;
}
