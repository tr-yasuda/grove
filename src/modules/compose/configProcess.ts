import { spawn } from "node:child_process";

const MAX_COMPOSE_CONFIG_OUTPUT_BYTES = 1024 * 1024;

export function runComposeConfig(
  docker: string,
  args: string[],
  cwd: string,
  input: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  return new Promise<string>((resolve, reject) => {
    const child = spawn(docker, args, {
      cwd,
      env: {},
      stdio: ["pipe", "pipe", "ignore"],
      detached: true,
    });
    const output: Buffer[] = [];
    let bytes = 0;
    let launchError: Error | undefined;
    let stopped = false;

    function stopGroup() {
      if (!child.pid || stopped) return;
      stopped = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // Docker and its Compose plugin may already have exited.
      }
    }

    signal.addEventListener("abort", stopGroup, { once: true });
    child.once("exit", stopGroup);
    child.once("error", (error) => {
      launchError = error;
    });
    child.stdin.on("error", () => {});
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.byteLength;
      if (bytes > MAX_COMPOSE_CONFIG_OUTPUT_BYTES) stopGroup();
      else output.push(chunk);
    });
    child.once("close", (status) => {
      signal.removeEventListener("abort", stopGroup);
      if (signal.aborted) reject(signal.reason);
      else if (launchError) reject(launchError);
      else if (status !== 0 || bytes > MAX_COMPOSE_CONFIG_OUTPUT_BYTES)
        reject(Error("Docker Compose configuration failed"));
      else resolve(Buffer.concat(output).toString("utf8"));
    });
    child.stdin.end(input);
  });
}
