import { spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, isAbsolute, join } from "node:path";
import { parseXmlDocument } from "slimdom";

export const KOTLIN_INPUT_MAX_BYTES = 1024 * 1024;
const KOTLIN_OUTPUT_MAX_BYTES = 4 * 1024 * 1024;
const KOTLIN_TIMEOUT_MS = 30_000;
const KOTLIN_ISSUE_LIMIT = 100;
const KOTLIN_MESSAGE_LIMIT = 1_000;

type KotlinIssue = {
  line: number;
  column: number;
  message: string;
  severity: "error" | "warning";
};
export type KotlinFailure =
  | "unavailable"
  | "invalidOutput"
  | "failed"
  | "timeout"
  | "temporaryDirectory"
  | "outputLimit"
  | "cancelled"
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

function runCompiler(
  directory: string,
  sourceFile: string,
  signal: AbortSignal,
): Promise<
  | { kind: "exited"; code: number | null; output: string }
  | { kind: KotlinFailure }
> {
  if (signal.aborted) return Promise.resolve({ kind: "cancelled" });
  const path = process.env.PATH?.split(delimiter)
    .filter(isAbsolute)
    .join(delimiter);
  if (!path || process.platform === "win32")
    return Promise.resolve({ kind: "unavailable" });
  return new Promise((resolve) => {
    const child = spawn(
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
        join(directory, "classes"),
        sourceFile,
      ],
      {
        cwd: directory,
        detached: true,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        // The launcher accepts environment variables that change JVM options and its entry point.
        env: {
          PATH: path,
          JAVA_HOME: isAbsolute(process.env.JAVA_HOME ?? "")
            ? process.env.JAVA_HOME
            : undefined,
          LC_ALL: "C.UTF-8",
          TMPDIR: directory,
        },
      },
    );
    const output: Buffer[] = [];
    let outputBytes = 0;
    let failure: KotlinFailure | undefined;
    let stopped = false;
    function stopGroup() {
      if (stopped || !child.pid || child.pid <= 1) return;
      stopped = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // The launcher and JVM may already have exited.
      }
    }
    function fail(kind: KotlinFailure) {
      failure ??= kind;
      stopGroup();
      child.stdout.destroy();
      child.stderr.destroy();
    }
    function cancel() {
      fail("cancelled");
    }
    function collect(chunk: Buffer) {
      outputBytes += chunk.length;
      if (outputBytes > KOTLIN_OUTPUT_MAX_BYTES) fail("outputLimit");
      else output.push(chunk);
    }
    const deadline = setTimeout(() => fail("timeout"), KOTLIN_TIMEOUT_MS);
    signal.addEventListener("abort", cancel, { once: true });
    child.once("error", (error: NodeJS.ErrnoException) =>
      fail(
        error.code === "ENOENT" || error.code === "EACCES"
          ? "unavailable"
          : "failed",
      ),
    );
    child.once("exit", stopGroup);
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", collect);
      stream.once("error", () => fail("failed"));
    }
    child.once("close", (code) => {
      clearTimeout(deadline);
      signal.removeEventListener("abort", cancel);
      resolve(
        failure
          ? { kind: failure }
          : {
              kind: "exited",
              code,
              output: Buffer.concat(output).toString("utf8"),
            },
      );
    });
  });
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
    const result = await runCompiler(workingPath, sourceFile, signal);
    return result.kind === "exited"
      ? readDiagnostics(result.output, sourceFile, text, result.code)
      : result;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
