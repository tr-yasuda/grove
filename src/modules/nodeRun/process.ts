import { spawn } from "node:child_process";
import { delimiter, extname } from "node:path";
import { Readable } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import { ownsLocalInspector } from "../../platform/inspectorOwner.ts";
import type { NodeDebugMove, NodeRunFailure } from "./contract.ts";
import { NodeDebugger, type NodeDebugSettings } from "./debugger.ts";
import { nodeSearchPath } from "./target.ts";
import { captureNodeCpuProfile } from "./cpuProfile.ts";
import {
  NODE_CPU_PROFILE_ENV,
  NODE_CPU_PROFILE_FD,
} from "./cpuProfileLimits.ts";

const PIPE_DRAIN_MS = 2_000;
const OUTPUT_TAIL_UNITS = 32_768;
const INSPECTOR_START_MS = 10_000;
const MAX_INSPECTOR_NOTICE_UNITS = 256;
const INSPECTOR_STARTUP_LOG =
  /^(?:For help, see: https:\/\/nodejs.org\/(?:en\/docs\/inspector|learn\/getting-started\/debugging)|Debugger attached\.)\r?\n/gm;
const LISTENING =
  /^Debugger listening on (ws:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

type DebugProcess = Omit<NodeDebugSettings, "cwd" | "failed">;

export function appendNodeOutput(previous: string, chunk: string) {
  const combined = previous + stripVTControlCharacters(chunk);
  const tail = combined.slice(-OUTPUT_TAIL_UNITS);
  return {
    tail: /^[\uDC00-\uDFFF]/.test(tail) ? tail.slice(1) : tail,
    clipped: combined.length > OUTPUT_TAIL_UNITS,
  };
}

function nodeEnvironment(cwd: string) {
  const env: NodeJS.ProcessEnv = {
    PWD: cwd,
    PATH: nodeSearchPath().join(delimiter),
  };
  // Inherited Node options and dynamic-loader variables can preload code.
  for (const name of [
    "HOME",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "LOGNAME",
    "TEMP",
    "TMP",
    "TMPDIR",
    "TZ",
    "USER",
  ]) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

export function spawnNodeScript({
  cwd,
  executable,
  source,
  args,
  debug,
  profileCpu,
  output,
  onStart,
  onExit,
  onError,
}: {
  cwd: string;
  executable: string;
  source: string;
  args: string[];
  debug?: DebugProcess;
  profileCpu: boolean;
  output: (stream: "stdout" | "stderr", chunk: string) => void;
  onStart: () => void;
  onExit: () => void;
  onError: (kind: NodeRunFailure) => void;
}) {
  const flags = debug
    ? ["--inspect-brk=127.0.0.1:0", "--inspect-publish-uid=stderr"]
    : [];
  const env = nodeEnvironment(cwd);
  if (profileCpu) {
    const moduleUrl = new URL(import.meta.url);
    const preload = new URL(
      `./cpuProfileInNode${extname(moduleUrl.pathname)}`,
      moduleUrl,
    );
    flags.push("--import", preload.href);
    env[NODE_CPU_PROFILE_ENV] = "1";
  }
  const child = spawn(executable, [...flags, "--", source, ...args], {
    cwd,
    detached: true,
    stdio: ["ignore", "pipe", "pipe", profileCpu ? "pipe" : "ignore"],
    env,
  });
  const profileFd = child.stdio[NODE_CPU_PROFILE_FD];
  const profileStream = profileFd instanceof Readable ? profileFd : undefined;
  const profileData = profileStream && captureNodeCpuProfile(profileStream);
  let groupSignalled = false;
  let reportedFirstPause = false;
  let debugSession: NodeDebugger | undefined;
  let drain: NodeJS.Timeout | undefined;
  const startup = debug
    ? setTimeout(() => fail("inspector"), INSPECTOR_START_MS)
    : undefined;
  function stop() {
    clearTimeout(startup);
    const pid = child.pid;
    if (!pid || pid <= 1 || groupSignalled) return;
    groupSignalled = true;
    try {
      process.kill(-pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") onError("failed");
    }
  }
  function fail(kind: NodeRunFailure) {
    onError(kind);
    stop();
  }

  async function attachDebugger(
    settings: DebugProcess,
    endpoint: string,
    port: number,
  ) {
    const pid = child.pid;
    const ownsPort = pid !== undefined && (await ownsLocalInspector(pid, port));
    if (groupSignalled) return;
    if (
      !ownsPort ||
      child.pid !== pid ||
      child.exitCode !== null ||
      child.signalCode !== null
    ) {
      fail("inspector");
      return;
    }
    debugSession = new NodeDebugger(endpoint, {
      ...settings,
      cwd,
      failed: fail,
      paused: (pause, breakpoints) => {
        reportedFirstPause = true;
        clearTimeout(startup);
        settings.paused(pause, breakpoints);
      },
    });
  }

  function stderr(chunk: string) {
    const visible =
      debug && !reportedFirstPause
        ? chunk.replace(INSPECTOR_STARTUP_LOG, "")
        : chunk;
    if (visible) output("stderr", visible);
  }

  let notice = debug ? "" : undefined;
  function readStderr(chunk: string) {
    if (notice === undefined) {
      stderr(chunk);
      return;
    }
    const end = chunk.indexOf("\n");
    if (end < 0) {
      notice += chunk;
      if (notice.length > MAX_INSPECTOR_NOTICE_UNITS) {
        output("stderr", notice);
        notice = undefined;
        fail("inspector");
      }
      return;
    }
    const line = notice + chunk.slice(0, end);
    notice = undefined;
    const match = LISTENING.exec(line);
    if (debug && match?.[1]) {
      void attachDebugger(debug, match[1], Number(match[2])).catch(() =>
        fail("inspector"),
      );
    } else {
      output("stderr", line + "\n");
      fail("inspector");
    }
    if (end + 1 < chunk.length) stderr(chunk.slice(end + 1));
  }
  child.stdout
    ?.setEncoding("utf8")
    .on("data", (chunk: string) => output("stdout", chunk))
    .once("error", () => fail("failed"));
  child.stderr
    ?.setEncoding("utf8")
    .on("data", readStderr)
    .once("error", () => fail("failed"));
  child.once("error", () => fail("failed"));
  child.once("spawn", onStart);
  child.once("exit", () => {
    onExit();
    stop();
    // Disconnecting a live debuggee resumes it. Wait until its exit.
    debugSession?.close();
    // A descendant in another process group can hold an inherited pipe.
    drain = setTimeout(() => {
      child.stdout?.destroy();
      child.stderr?.destroy();
      profileStream?.destroy();
    }, PIPE_DRAIN_MS).unref();
  });
  const completion = new Promise<{
    exitCode: number | null;
    exitSignal: NodeJS.Signals | null;
    profileData?: string;
  }>((resolve) => {
    child.once("close", (exitCode, exitSignal) => {
      clearTimeout(drain);
      clearTimeout(startup);
      debugSession?.close();
      if (notice) output("stderr", notice);
      resolve({
        exitCode,
        exitSignal,
        profileData: profileData?.(),
      });
    });
  });
  return {
    stop,
    completion,
    move: async (pauseId: string, action: NodeDebugMove) => {
      try {
        return (await debugSession?.move(pauseId, action)) ?? false;
      } catch {
        if (!groupSignalled) fail("inspector");
        return false;
      }
    },
    inspect: (pauseId: string, frame: number) =>
      debugSession?.inspect(pauseId, frame),
    expand: (pauseId: string, frame: number, handle: string) =>
      debugSession?.expand(pauseId, frame, handle),
  };
}
