import { spawn } from "node:child_process";
import { delimiter, extname } from "node:path";
import { Readable } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import { ownsLocalInspector } from "../../platform/inspectorOwner.ts";
import { confirmProcessGroupExited } from "../../platform/processGroup.ts";
import {
  canSignalScriptGroup,
  type NodeDebugMove,
  type NodeRunFailure,
  type NodeRunState,
  type ScriptGroupSignal,
  type ScriptInterpreter,
  type ScriptStopTrigger,
} from "./contract.ts";
import { NodeDebugger, type NodeDebugSettings } from "./debugger.ts";
import { nodeSearchPath } from "./target.ts";
import { groovyLauncher } from "./groovyLaunch.ts";
import { SCRIPT_SOURCE_FD } from "./scriptSnapshot.ts";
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

export function appendScriptOutput(previous: string, chunk: string) {
  const combined = previous + stripVTControlCharacters(chunk);
  const tail = combined.slice(-OUTPUT_TAIL_UNITS);
  return {
    tail: /^[\uDC00-\uDFFF]/.test(tail) ? tail.slice(1) : tail,
    clipped: combined.length > OUTPUT_TAIL_UNITS,
  };
}

function scriptEnvironment(cwd: string) {
  const searchPath = nodeSearchPath();
  const env: NodeJS.ProcessEnv = {
    PWD: cwd,
    // POSIX shells interpret an empty PATH as the working directory.
    PATH: (searchPath.length > 0 ? searchPath : ["/usr/bin", "/bin"]).join(
      delimiter,
    ),
  };
  // Node options, shell startup settings, and loader variables can preload code.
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

export function spawnScript({
  cwd,
  executable,
  source,
  sourceDescriptor,
  interpreter,
  args,
  debug,
  profileCpu,
  output,
  onStart,
  onExit,
  onError,
  onStopFailure,
}: {
  cwd: string;
  executable: string;
  source: string;
  sourceDescriptor?: number;
  interpreter?: ScriptInterpreter;
  args: string[];
  debug?: DebugProcess;
  profileCpu: boolean;
  output: (stream: "stdout" | "stderr", chunk: string) => void;
  onStart: () => void;
  onExit: () => void;
  onError: (kind: NodeRunFailure) => void;
  onStopFailure: (failure?: NodeRunState["stopFailed"]) => void;
}) {
  const flags = debug
    ? ["--inspect-brk=127.0.0.1:0", "--inspect-publish-uid=stderr"]
    : [];
  const env = scriptEnvironment(cwd);
  if (profileCpu) {
    const moduleUrl = new URL(import.meta.url);
    const preload = new URL(
      `./cpuProfileInNode${extname(moduleUrl.pathname)}`,
      moduleUrl,
    );
    flags.push("--import", preload.href);
    env[NODE_CPU_PROFILE_ENV] = "1";
  }
  const entry =
    sourceDescriptor === undefined ? source : `/dev/fd/${SCRIPT_SOURCE_FD}`;
  const commandLine =
    interpreter === "groovy"
      ? ["-e", groovyLauncher]
      : [...flags, "--", entry, ...args];
  const child = spawn(executable, commandLine, {
    cwd,
    detached: true,
    stdio: [
      "ignore",
      "pipe",
      "pipe",
      sourceDescriptor ?? (profileCpu ? "pipe" : "ignore"),
    ],
    env,
  });
  const profileFd = child.stdio[NODE_CPU_PROFILE_FD];
  const profileStream = profileFd instanceof Readable ? profileFd : undefined;
  const profileData = profileStream && captureNodeCpuProfile(profileStream);
  let groupSignal: ScriptGroupSignal = "untried";
  let leaderExited = false;
  let stopping = false;
  let checkClosedGroup: (() => void) | undefined;
  let reportedFirstPause = false;
  let debugSession: NodeDebugger | undefined;
  let drain: NodeJS.Timeout | undefined;
  const startup = debug
    ? setTimeout(() => fail("inspector"), INSPECTOR_START_MS)
    : undefined;
  function stop(trigger: ScriptStopTrigger) {
    stopping = true;
    clearTimeout(startup);
    const pid = child.pid;
    if (
      pid &&
      pid > 1 &&
      canSignalScriptGroup(leaderExited, groupSignal, trigger)
    ) {
      try {
        process.kill(-pid, "SIGKILL");
        groupSignal = "complete";
      } catch (error) {
        groupSignal =
          (error as NodeJS.ErrnoException).code === "ESRCH"
            ? "complete"
            : "denied";
      }
    }
    onStopFailure(
      !leaderExited && groupSignal === "denied" ? "signal" : undefined,
    );
    checkClosedGroup?.();
  }
  function fail(kind: NodeRunFailure) {
    onError(kind);
    stop("request");
  }

  async function attachDebugger(
    settings: DebugProcess,
    endpoint: string,
    port: number,
  ) {
    const pid = child.pid;
    const ownsPort = pid !== undefined && (await ownsLocalInspector(pid, port));
    if (stopping) return;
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
    leaderExited = true;
    onExit();
    stop("exit");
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
      const result = { exitCode, exitSignal, profileData: profileData?.() };
      let checking = false;
      checkClosedGroup = () => {
        if (checking) return;
        checking = true;
        const pid = child.pid;
        const confirmed =
          pid && pid > 1
            ? confirmProcessGroupExited(pid)
            : Promise.resolve(true);
        void confirmed.then((exited) => {
          checking = false;
          onStopFailure(exited ? undefined : "confirmation");
          if (exited) {
            checkClosedGroup = undefined;
            resolve(result);
          }
        });
      };
      checkClosedGroup();
    });
  });
  return {
    stop: () => stop("request"),
    completion,
    move: async (pauseId: string, action: NodeDebugMove) => {
      try {
        return (await debugSession?.move(pauseId, action)) ?? false;
      } catch {
        if (!stopping) fail("inspector");
        return false;
      }
    },
    inspect: (pauseId: string, frame: number) =>
      debugSession?.inspect(pauseId, frame),
    expand: (pauseId: string, frame: number, handle: string) =>
      debugSession?.expand(pauseId, frame, handle),
  };
}
