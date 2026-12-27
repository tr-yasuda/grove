import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, realpath, stat, writeFile } from "node:fs/promises";
import { delimiter, isAbsolute, join, relative, sep } from "node:path";
import { type JfrResult, readProfile } from "./profile.ts";
import { jfrReaderSource } from "./readerSource.ts";

const MAX_PROCESS_OUTPUT_BYTES = 16 * 1024 * 1024;

export function pathIsWithin(directory: string, path: string) {
  const remainder = relative(directory, path);
  return (
    !isAbsolute(remainder) &&
    remainder !== ".." &&
    !remainder.startsWith(".." + sep)
  );
}

export async function trustedJava(checkouts: string[]) {
  if (process.platform === "win32") return undefined;
  const configuredJava = process.env.GROVE_JFR_JAVA;
  const javaHome = process.env.JAVA_HOME;
  const pathCandidates = (process.env.PATH ?? "")
    .split(delimiter)
    .filter(isAbsolute)
    .map((directory) => join(directory, "java"));
  if (javaHome && isAbsolute(javaHome))
    pathCandidates.unshift(join(javaHome, "bin", "java"));
  const candidates = configuredJava ? [configuredJava] : pathCandidates;
  for (const candidate of candidates) {
    if (
      !isAbsolute(candidate) ||
      checkouts.some((root) => pathIsWithin(root, candidate))
    )
      continue;
    try {
      const actual = await realpath(candidate);
      if (checkouts.some((root) => pathIsWithin(root, actual))) continue;
      if (!(await stat(actual)).isFile()) continue;
      await access(actual, constants.X_OK);
      return actual;
    } catch {
      continue;
    }
  }
}

export async function runJfr(
  executable: string,
  directory: string,
  recordingFd: number,
  signal: AbortSignal,
): Promise<JfrResult> {
  await writeFile(join(directory, "GroveJfrReader.java"), jfrReaderSource, {
    flag: "wx",
    mode: 0o600,
    signal,
  });
  signal.throwIfAborted();
  return new Promise((resolve) => {
    const child = spawn(
      executable,
      [
        "-Xmx256m",
        "-XX:+UseSerialGC",
        "-XX:ActiveProcessorCount=2",
        "-XX:+DisableAttachMechanism",
        "-XX:-CreateCoredumpOnCrash",
        "-XX:ErrorFile=./java-error.log",
        "-Djava.io.tmpdir=.",
        "--source",
        "17",
        "GroveJfrReader.java",
        process.platform === "linux" ? "/proc/self/fd/3" : "/dev/fd/3",
        String(process.pid),
      ],
      {
        cwd: directory,
        // CLASSPATH, JAVA_TOOL_OPTIONS, JDK_JAVA_OPTIONS and loader variables
        // can load code before the fixed reader's main method.
        env: { LANG: "C.UTF-8" },
        stdio: ["ignore", "pipe", "pipe", recordingFd],
        detached: true,
        windowsHide: true,
      },
    );
    const chunks: Buffer[] = [];
    let outputBytes = 0;
    let failure: JfrResult | undefined;
    let stopped = false;
    function stop() {
      if (stopped || !child.pid) return;
      stopped = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // The process group may already have exited.
      }
    }
    function fail(kind: "cancelled" | "failed" | "jdkUnavailable" | "limit") {
      failure ??= { kind };
      stop();
      child.stdout?.destroy();
      child.stderr?.destroy();
    }
    const cancel = () => fail("cancelled");
    function withinLimit(bytes: Buffer) {
      outputBytes += bytes.length;
      if (outputBytes > MAX_PROCESS_OUTPUT_BYTES) {
        fail("limit");
        return false;
      }
      return true;
    }
    child.stdout?.on("data", (bytes: Buffer) => {
      if (withinLimit(bytes)) chunks.push(bytes);
    });
    child.stderr?.on("data", withinLimit);
    child.stdout?.on("error", () => fail("failed"));
    child.stderr?.on("error", () => fail("failed"));
    signal.addEventListener("abort", cancel, { once: true });
    child.once("error", () => fail("jdkUnavailable"));
    child.once("exit", stop);
    child.once("close", (code) => {
      signal.removeEventListener("abort", cancel);
      if (failure) return resolve(failure);
      if (code === 2) return resolve({ kind: "invalid" });
      if (code === 3) return resolve({ kind: "limit" });
      const bytes = Buffer.concat(chunks);
      if (code !== 0)
        return resolve({ kind: bytes.length ? "failed" : "jdkUnavailable" });
      try {
        const output = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        const profile = readProfile(output);
        resolve(
          typeof profile === "string"
            ? { kind: profile === "limit" ? "limit" : "failed" }
            : { kind: "analyzed", profile },
        );
      } catch {
        resolve({ kind: "failed" });
      }
    });
  });
}
