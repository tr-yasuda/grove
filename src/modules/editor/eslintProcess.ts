import { spawn } from "node:child_process";
import { z } from "zod";
import { worktreeEnvironment } from "../../platform/worktreeEnvironment.ts";

export const ESLINT_INPUT_MAX_BYTES = 1024 * 1024;
const ESLINT_OUTPUT_MAX_BYTES = 4 * 1024 * 1024;
const ESLINT_TIMEOUT_MS = 15_000;
const ESLINT_ISSUE_LIMIT = 100;
const ESLINT_MESSAGE_LIMIT = 1_000;

export type EslintMode = "check" | "fix";

export type EslintFailure = {
  kind:
    | "unavailable"
    | "noConfig"
    | "changed"
    | "busy"
    | "inputLimit"
    | "timeout"
    | "outputLimit"
    | "configuration"
    | "fatal"
    | "invalidOutput"
    | "failed"
    | "cancelled";
};

const messageSchema = z.object({
  severity: z.union([z.literal(1), z.literal(2)]),
  ruleId: z.string().nullable(),
  message: z.string(),
  line: z.int().nonnegative().optional(),
  column: z.int().nonnegative().optional(),
  fatal: z.boolean().optional(),
});
const reportSchema = z.tuple([
  z.object({
    filePath: z.string(),
    messages: z.custom<unknown[]>(Array.isArray),
    output: z.string().optional(),
    fatalErrorCount: z.int().nonnegative().optional(),
  }),
]);
export type EslintIssue = Omit<z.infer<typeof messageSchema>, "fatal">;
type EslintDiagnostics = { total: number; issues: EslintIssue[] };

export type EslintResult =
  | EslintFailure
  | { kind: "ignored" }
  | (EslintDiagnostics &
      ({ kind: "checked" } | { kind: "fixed"; text: string }));

function diagnostics(
  stdout: Buffer,
  filename: string,
  mode: EslintMode,
  text: string,
): EslintResult {
  let value: unknown;
  try {
    value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(stdout),
    );
  } catch {
    return { kind: "invalidOutput" };
  }
  if (Array.isArray(value) && value.length === 0) return { kind: "ignored" };
  const report = reportSchema.safeParse(value);
  if (!report.success || report.data[0].filePath !== filename)
    return { kind: "invalidOutput" };
  const { messages, output, fatalErrorCount } = report.data[0];
  const fix = mode === "fix";
  if (fix) {
    if (fatalErrorCount === undefined || /[\uD800-\uDFFF]/u.test(output ?? ""))
      return { kind: "invalidOutput" };
    if (fatalErrorCount) return { kind: "fatal" };
  }
  const issues: EslintIssue[] = [];
  const inspectionLimit = fix
    ? messages.length
    : Math.min(messages.length, ESLINT_ISSUE_LIMIT);
  for (let index = 0; index < inspectionLimit; index++) {
    const parsed = messageSchema.safeParse(messages[index]);
    if (!parsed.success) return { kind: "invalidOutput" };
    const { fatal, ...issue } = parsed.data;
    if (fix && fatal) return { kind: "fatal" };
    if (index < ESLINT_ISSUE_LIMIT)
      issues.push({
        ...issue,
        ruleId: issue.ruleId?.slice(0, ESLINT_MESSAGE_LIMIT) ?? null,
        message: issue.message.slice(0, ESLINT_MESSAGE_LIMIT),
      });
  }
  const [first] = issues;
  // ESLint reports ignored and unconfigured paths as warnings without
  // a rule or position.
  if (
    messages.length === 1 &&
    first?.severity === 1 &&
    first.ruleId === null &&
    first.line === undefined &&
    first.message.startsWith("File ignored ")
  )
    return { kind: "ignored" };
  return fix && output !== undefined && output !== text
    ? { kind: "fixed", text: output, total: messages.length, issues }
    : { kind: "checked", total: messages.length, issues };
}

export function runEslintProcess(
  cwd: string,
  executable: string,
  filename: string,
  config: string,
  text: string,
  signal: AbortSignal,
  mode: EslintMode,
): Promise<EslintResult> {
  if (signal.aborted) return Promise.resolve({ kind: "cancelled" });
  return new Promise((resolve) => {
    const hasProcessGroup = process.platform !== "win32";
    const child = spawn(
      executable,
      [
        "--stdin",
        "--stdin-filename",
        filename,
        "--format",
        "json",
        "--no-config-lookup",
        "--config",
        config,
        ...(mode === "fix" ? ["--fix-dry-run"] : []),
      ],
      {
        cwd,
        stdio: ["pipe", "pipe", "pipe"],
        detached: hasProcessGroup,
        windowsHide: true,
        env: {
          ...worktreeEnvironment(cwd),
          ESLINT_USE_FLAT_CONFIG: "true",
          NO_COLOR: "1",
        },
      },
    );
    const stdout: Buffer[] = [];
    let outputBytes = 0;
    let failure: EslintFailure["kind"] | undefined;
    let stopped = false;
    function stopGroup() {
      if (stopped || !child.pid || child.pid <= 1) return;
      stopped = true;
      try {
        if (hasProcessGroup) process.kill(-child.pid, "SIGKILL");
        else if (child.exitCode === null) child.kill("SIGKILL");
      } catch {
        // The PID may already have exited.
      }
    }
    function fail(kind: EslintFailure["kind"]) {
      failure ??= kind;
      stopGroup();
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    }
    function cancel() {
      fail("cancelled");
    }
    function collect(chunk: Buffer, keep: boolean) {
      outputBytes += chunk.byteLength;
      if (outputBytes > ESLINT_OUTPUT_MAX_BYTES) fail("outputLimit");
      else if (keep) stdout.push(chunk);
    }
    signal.addEventListener("abort", cancel, { once: true });
    const timeout = setTimeout(() => fail("timeout"), ESLINT_TIMEOUT_MS);
    child.once("error", () => fail("failed"));
    child.once("exit", stopGroup);
    child.stdin.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") fail("failed");
    });
    child.stdout.on("data", (chunk: Buffer) => collect(chunk, true));
    child.stderr.on("data", (chunk: Buffer) => collect(chunk, false));
    for (const stream of [child.stdout, child.stderr])
      stream.once("error", () => fail("failed"));
    child.once("close", (code) => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      if (failure) resolve({ kind: failure });
      else if (code === 2) resolve({ kind: "configuration" });
      else if (code === 0 || code === 1)
        resolve(diagnostics(Buffer.concat(stdout), filename, mode, text));
      else resolve({ kind: "failed" });
    });
    child.stdin.end(text);
  });
}
