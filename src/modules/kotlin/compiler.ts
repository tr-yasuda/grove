import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseXmlDocument } from "slimdom";
import { runKotlinTool, type KotlinToolFailure } from "./toolProcess.ts";

export const KOTLIN_INPUT_MAX_BYTES = 1024 * 1024;
const KOTLIN_ISSUE_LIMIT = 100;
const KOTLIN_MESSAGE_LIMIT = 1_000;

type KotlinIssue = {
  line: number;
  column: number;
  message: string;
  severity: "error" | "warning";
};
export type KotlinFailure =
  | KotlinToolFailure
  | "invalidOutput"
  | "temporaryDirectory"
  | "inputLimit"
  | "changed";
export type KotlinResult =
  | { kind: KotlinFailure }
  | { kind: "checked"; issues: KotlinIssue[] };

// Kotlin escapes markup in its XML renderer but can emit literal XML 1.0
// control characters from diagnostic messages, including annotation arguments.
function xmlCharacters(value: string) {
  return value.replace(
    /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu,
    "�",
  );
}

function readDiagnostics(
  output: string,
  sourceFile: string,
  text: string,
  exitCode: number | null,
): KotlinResult {
  if (exitCode !== 0 && exitCode !== 1) return { kind: "failed" };
  if (output.includes("<!")) return { kind: "invalidOutput" };
  let messages: ReturnType<typeof parseXmlDocument>["documentElement"];
  try {
    messages = parseXmlDocument(xmlCharacters(output)).documentElement;
  } catch {
    return { kind: "invalidOutput" };
  }
  if (messages?.tagName !== "MESSAGES") return { kind: "invalidOutput" };
  const issues: KotlinIssue[] = [];
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
  const reportedPath = xmlCharacters(sourceFile).replace(/\r\n?|[\n\t]/g, " ");
  let hasError = false;
  for (const diagnostic of messages.children) {
    const level = diagnostic.tagName;
    if (level === "exception") return { kind: "failed" };
    if (level !== "error" && level !== "warning") continue;
    const path = diagnostic.getAttribute("path");
    if (path === null) {
      if (level === "error") return { kind: "failed" };
      continue;
    }
    if (path !== reportedPath) return { kind: "invalidOutput" };
    const line = Number(diagnostic.getAttribute("line"));
    const column = Number(diagnostic.getAttribute("column"));
    if (
      !Number.isInteger(line) ||
      !Number.isInteger(column) ||
      line < 1 ||
      column < 1 ||
      column > (lines[line - 1]?.length ?? -1) + 1 ||
      diagnostic.firstElementChild !== null
    )
      return { kind: "invalidOutput" };
    hasError ||= level === "error";
    const issue: KotlinIssue = {
      line,
      column,
      severity: level,
      message: (diagnostic.textContent ?? "").slice(0, KOTLIN_MESSAGE_LIMIT),
    };
    if (
      issues.length < KOTLIN_ISSUE_LIMIT &&
      !issues.some(
        (other) =>
          other.line === line &&
          other.column === column &&
          other.severity === level &&
          other.message === issue.message,
      )
    )
      issues.push(issue);
  }
  return hasError === (exitCode === 1)
    ? { kind: "checked", issues }
    : { kind: "invalidOutput" };
}

export async function compileBuffer(
  fileName: string,
  text: string,
  signal: AbortSignal,
  temporaryRoot = tmpdir(),
): Promise<KotlinResult> {
  if (basename(fileName) !== fileName || !fileName.endsWith(".kt"))
    return { kind: "changed" };
  signal.throwIfAborted();
  const directory = await mkdtemp(join(temporaryRoot, "grove-kotlinc-"));
  try {
    const workingPath = await realpath(directory);
    const sourceFile = join(workingPath, fileName);
    await mkdir(join(workingPath, "classpath"));
    await writeFile(sourceFile, text, {
      encoding: "utf8",
      mode: 0o600,
      signal,
    });
    const result = await runKotlinTool(
      "kotlinc",
      [
        "-J-Xmx512m",
        "-J-Dfile.encoding=UTF-8",
        "-J-Duser.language=en",
        // Plain diagnostics print source lines verbatim. XML keeps those separate from positions.
        "-J-Dorg.jetbrains.kotlin.cliMessageRenderer=XML",
        "-no-reflect",
        "-classpath",
        // An absolute path can be split into classpath entries when TMPDIR contains a colon.
        "classpath",
        "-d",
        join(workingPath, "classes"),
        sourceFile,
      ],
      workingPath,
      signal,
    );
    return result.kind === "exited"
      ? readDiagnostics(result.output, sourceFile, text, result.code)
      : result;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
