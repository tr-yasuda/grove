import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { worktreeEnvironment } from "../../platform/worktreeEnvironment.ts";

export const PRETTIER_INPUT_MAX_BYTES = 1024 * 1024;
export const PRETTIER_RESULT_MAX_BYTES = 2 * 1024 * 1024;
const PRETTIER_PROCESS_OUTPUT_MAX_BYTES = 8 * 1024 * 1024;
const PRETTIER_TIMEOUT_MS = 15_000;

export type PrettierFailure = {
  kind:
    | "busy"
    | "changed"
    | "unavailable"
    | "configuration"
    | "unsupported"
    | "unsupportedVersion"
    | "lineEndings"
    | "inputLimit"
    | "metadataLimit"
    | "outputLimit"
    | "timeout"
    | "failed"
    | "cancelled";
};
const responseSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("formatted"),
    text: z.string(),
    config: z.string().optional(),
  }),
  z.object({ kind: z.literal("ignored") }),
  z.object({ kind: z.literal("unsupported") }),
  z.object({ kind: z.literal("configuration") }),
  z.object({ kind: z.literal("outputLimit") }),
]);
export type PrettierResult =
  | PrettierFailure
  | { kind: "ignored" }
  | { kind: "formatted"; text: string; config?: string };
export type PrettierRequest = {
  entry: string;
  version: string;
  filename: string;
  configPaths: string[];
  ignorePaths: string[];
  editorConfig?: { filename: string; emptyConfig: string };
  source: string;
  endOfLine: "crlf" | "lf";
};

export function runPrettierProcess(
  cwd: string,
  request: PrettierRequest,
  signal: AbortSignal,
): Promise<PrettierResult> {
  if (signal.aborted) return Promise.resolve({ kind: "cancelled" });
  const sourceExtension = import.meta.url.endsWith(".ts") ? ".ts" : ".js";
  const script = fileURLToPath(
    new URL(`./prettierWorker${sourceExtension}`, import.meta.url),
  );
  const hasProcessGroup = process.platform !== "win32";
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script], {
      cwd,
      stdio: ["pipe", "pipe", "pipe", "pipe"],
      detached: hasProcessGroup,
      windowsHide: true,
      env: { ...worktreeEnvironment(cwd), ELECTRON_RUN_AS_NODE: "1" },
    });
    const resultPipe = child.stdio[3];
    const output: Buffer[] = [];
    let totalBytes = 0;
    let failure: PrettierFailure["kind"] | undefined;
    let stopped = false;
    function stopGroup() {
      if (stopped || !child.pid || child.pid <= 1) return;
      stopped = true;
      try {
        if (hasProcessGroup) process.kill(-child.pid, "SIGKILL");
        else if (child.exitCode === null) child.kill("SIGKILL");
      } catch {
        // The process may already have exited.
      }
    }
    function fail(kind: PrettierFailure["kind"]) {
      failure ??= kind;
      stopGroup();
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      resultPipe?.destroy();
    }
    function cancel() {
      fail("cancelled");
    }
    function collect(chunk: Buffer) {
      totalBytes += chunk.byteLength;
      if (totalBytes > PRETTIER_PROCESS_OUTPUT_MAX_BYTES) fail("outputLimit");
    }
    signal.addEventListener("abort", cancel, { once: true });
    const timeout = setTimeout(() => fail("timeout"), PRETTIER_TIMEOUT_MS);
    child.once("error", () => fail("failed"));
    child.once("exit", stopGroup);
    child.stdin.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") fail("failed");
    });
    for (const stream of [child.stdout, child.stderr, resultPipe]) {
      stream?.on("data", collect);
      stream?.once("error", () => fail("failed"));
    }
    resultPipe?.on("data", (chunk: Buffer) => {
      if (!failure) output.push(chunk);
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      if (failure || code !== 0) return resolve({ kind: failure ?? "failed" });
      try {
        resolve(
          responseSchema.parse(
            JSON.parse(Buffer.concat(output).toString("utf8")),
          ),
        );
      } catch {
        resolve({ kind: "failed" });
      }
    });
    child.stdin.end(JSON.stringify(request));
  });
}
