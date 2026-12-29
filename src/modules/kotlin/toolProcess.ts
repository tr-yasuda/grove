import { spawn } from "node:child_process";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const KOTLIN_OUTPUT_MAX_BYTES = 4 * 1024 * 1024;
const KOTLIN_TIMEOUT_MS = 30_000;
export const KOTLIN_TOOL_NOT_FOUND_EXIT = 127;
const guardianScript = fileURLToPath(
  new URL(
    import.meta.url.endsWith(".ts") ? "./toolGuardian.ts" : "./toolGuardian.js",
    import.meta.url,
  ),
);

export type KotlinToolFailure =
  | "unavailable"
  | "failed"
  | "timeout"
  | "outputLimit"
  | "cancelled";

export async function kotlinTemporaryRoot(
  worktree: string,
  repository: string,
) {
  const directory = await realpath(tmpdir()).catch(() => undefined);
  if (!directory) return undefined;
  for (const checkout of [worktree, repository]) {
    const path = relative(checkout, directory);
    if (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`))
      return undefined;
  }
  return directory;
}

export function kotlinToolPath() {
  return process.env.PATH?.split(delimiter).filter(isAbsolute) ?? [];
}

export function runKotlinTool(
  executable: string,
  args: string[],
  directory: string,
  signal: AbortSignal,
  input?: Buffer,
): Promise<
  | { kind: "exited"; code: number | null; output: string }
  | { kind: KotlinToolFailure }
> {
  if (signal.aborted) return Promise.resolve({ kind: "cancelled" });
  const path = kotlinToolPath().join(delimiter);
  if (!path || process.platform === "win32")
    return Promise.resolve({ kind: "unavailable" });
  return new Promise((resolve) => {
    // kotlinc and java accept environment variables that change JVM options.
    const environment = {
      PATH: path,
      JAVA_HOME: isAbsolute(process.env.JAVA_HOME ?? "")
        ? process.env.JAVA_HOME
        : undefined,
      LC_ALL: "C.UTF-8",
      TMPDIR: directory,
    };
    const options = { cwd: directory, detached: true, windowsHide: true };
    const child = input
      ? spawn(process.execPath, [guardianScript, executable, ...args], {
          ...options,
          stdio: ["pipe", "pipe", "pipe", "ipc"],
          env: { ...environment, ELECTRON_RUN_AS_NODE: "1" },
        })
      : spawn(executable, args, {
          ...options,
          stdio: ["ignore", "pipe", "pipe"],
          env: environment,
        });
    const streams = [child.stdout, child.stderr].filter(
      (stream) => stream !== null,
    );
    const output: Buffer[] = [];
    let outputBytes = 0;
    let failure: KotlinToolFailure | undefined;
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
    function fail(kind: KotlinToolFailure) {
      failure ??= kind;
      stopGroup();
      child.stdin?.destroy();
      for (const stream of streams) stream.destroy();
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
    const stdin = child.stdin;
    if (stdin) {
      stdin.once("error", (error: NodeJS.ErrnoException) => {
        if (error.code !== "EPIPE") fail("failed");
      });
      child.once("spawn", () => stdin.end(input));
    }
    for (const stream of streams) {
      stream.on("data", collect);
      stream.once("error", () => fail("failed"));
    }
    child.once("close", (code) => {
      clearTimeout(deadline);
      signal.removeEventListener("abort", cancel);
      if (input && code === KOTLIN_TOOL_NOT_FOUND_EXIT)
        failure ??= "unavailable";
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
