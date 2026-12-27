import { spawn } from "node:child_process";

export const LINT_INPUT_MAX_BYTES = 1024 * 1024;
const LINT_OUTPUT_MAX_BYTES = 4 * 1024 * 1024;
const LINT_TIMEOUT_MS = 15_000;
export const LINT_ISSUE_LIMIT = 100;
export const LINT_MESSAGE_LIMIT = 1_000;

type LintProcessFailure = {
  kind: "timeout" | "outputLimit" | "failed" | "cancelled";
};

export type LintFailure = {
  kind:
    | LintProcessFailure["kind"]
    | "unavailable"
    | "unsupportedVersion"
    | "noConfig"
    | "changed"
    | "busy"
    | "inputLimit"
    | "configuration"
    | "invalidOutput";
};

export type LintIssue = {
  severity: 1 | 2;
  ruleId: string | null;
  message: string;
  line?: number;
  column?: number;
};

export type LintDiagnostics = { total: number; issues: LintIssue[] };

export function runLintProcess(
  executable: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  text: string,
  signal: AbortSignal,
  stream: "stdout" | "stderr",
): Promise<
  LintProcessFailure | { kind: "exited"; code: number | null; output: Buffer }
> {
  if (signal.aborted) return Promise.resolve({ kind: "cancelled" });
  return new Promise((resolve) => {
    const hasProcessGroup = process.platform !== "win32";
    const child = spawn(executable, args, {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      detached: hasProcessGroup,
      windowsHide: true,
      env,
    });
    const output: Buffer[] = [];
    let outputBytes = 0;
    let failure: LintProcessFailure["kind"] | undefined;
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
    function fail(kind: LintProcessFailure["kind"]) {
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
      if (outputBytes > LINT_OUTPUT_MAX_BYTES) fail("outputLimit");
      else if (keep) output.push(chunk);
    }
    signal.addEventListener("abort", cancel, { once: true });
    const timeout = setTimeout(() => fail("timeout"), LINT_TIMEOUT_MS);
    child.once("error", () => fail("failed"));
    child.once("exit", stopGroup);
    child.stdin.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") fail("failed");
    });
    child.stdout.on("data", (chunk: Buffer) =>
      collect(chunk, stream === "stdout"),
    );
    child.stderr.on("data", (chunk: Buffer) =>
      collect(chunk, stream === "stderr"),
    );
    for (const outputStream of [child.stdout, child.stderr])
      outputStream.once("error", () => fail("failed"));
    child.once("close", (code) => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      if (failure) resolve({ kind: failure });
      else resolve({ kind: "exited", code, output: Buffer.concat(output) });
    });
    child.stdin.end(text);
  });
}
