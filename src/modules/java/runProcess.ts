import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { createInterface } from "node:readline";
import { StringDecoder } from "node:string_decoder";
import {
  javaExceptionMatches,
  type JavaFrame,
  type JavaMove,
  type JavaPause,
  type JavaRunFailure,
  type JavaRunPreview,
  type JavaValueView,
} from "./runContract.ts";
import {
  JavaValueRequests,
  decodeJavaDebugValue,
} from "./runValueInspection.ts";
import { javaRunHelper } from "./runHelper.ts";
import { javaIndexedValueHelper } from "./runIndexedValueHelper.ts";
import { gradleDebugHelper } from "./gradleDebugHelper.ts";
import { gradleDebugInit } from "./gradleDebugInit.ts";
import { GradleWorkers } from "../../platform/gradleWorkers.ts";
import { confirmProcessGroupExited } from "../../platform/processGroup.ts";
import { javaEnvironment, javaTemporaryRoot } from "./runTarget.ts";

const JAVA_START_TIMEOUT_MS = 35_000;
const GRADLE_START_TIMEOUT_MS = 65_000;
const JAVA_RESUME_TIMEOUT_MS = 5_000;
const MAX_JAVA_OUTPUT_UNITS = 32 * 1024;
export async function stageJavaSource(
  fileName: string,
  content: string,
  { worktree, repository }: { worktree: string; repository: string },
  gradle = false,
) {
  const temporaryRoot = await javaTemporaryRoot(worktree, repository);
  const staging = await mkdtemp(join(temporaryRoot, "grove-java-run-"));
  try {
    if (gradle) await writeFile(join(staging, "debug.gradle"), gradleDebugInit);
    else {
      await mkdir(join(staging, "source"));
      await writeFile(join(staging, "source", fileName), content);
    }
    await writeFile(
      join(staging, "GroveJavaRun.java"),
      javaRunHelper + javaIndexedValueHelper + gradleDebugHelper,
    );
    return staging;
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

type Stream = "stdout" | "stderr";
export function appendJavaOutput(previous: string, chunk: string) {
  const full = previous + chunk;
  const clipped = full.length > MAX_JAVA_OUTPUT_UNITS;
  const tail = full.slice(-MAX_JAVA_OUTPUT_UNITS);
  return {
    tail: /^[\uDC00-\uDFFF]/u.test(tail) ? tail.slice(1) : tail,
    clipped,
  };
}

type JavaProcessEvents = {
  compiled: () => void;
  attached: () => void;
  output: (stream: Stream, text: string) => void;
  bound: (line: number) => void;
  paused: (pause: Omit<JavaPause, "id">) => void;
  resumed: () => void;
  stopping: () => void;
};

export function spawnJavaRun(
  staging: string,
  fileName: string,
  preview: JavaRunPreview,
  session: string,
  events: JavaProcessEvents,
  buildRoot?: string,
) {
  const gradle = preview.gradle;
  const argumentsForHelper =
    gradle && buildRoot
      ? [
          "--gradle-debug",
          staging,
          gradle.executable,
          buildRoot,
          gradle.directory,
          gradle.task,
          gradle.className,
          gradle.method,
          String(preview.breakpoints[0]),
          relative(
            join(gradle.directory, "src/test/java"),
            join(preview.cwd, preview.path),
          ),
        ]
      : [
          staging,
          fileName,
          preview.cwd,
          preview.executable,
          preview.mode,
          preview.breakpoints.join(","),
          String(javaExceptionMatches(preview.exceptionStop, true)),
          String(javaExceptionMatches(preview.exceptionStop, false)),
          "é漢🌱",
          ...preview.args,
        ];
  const env = javaEnvironment();
  if (gradle) {
    env.JAVA_HOME = dirname(dirname(preview.executable));
    env.GRADLE_USER_HOME = process.env.GRADLE_USER_HOME;
  }
  const child = spawn(
    preview.executable,
    [
      "-Xmx256m",
      "-Dfile.encoding=UTF-8",
      "-Djava.net.preferIPv4Stack=true",
      "--add-modules",
      "jdk.jdi",
      join(staging, "GroveJavaRun.java"),
      ...argumentsForHelper,
    ],
    {
      cwd: staging,
      env,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const gradleWorkers = gradle ? GradleWorkers.track(child.pid) : undefined;
  let failure: JavaRunFailure | undefined;
  let exitCode: number | undefined;
  let signalled = false;
  let resumeTimeout: ReturnType<typeof setTimeout> | undefined;
  const values = new JavaValueRequests(() => fail("inspectionTimeout"));
  function stop() {
    events.stopping();
    values.close();
    clearTimeout(resumeTimeout);
    if (!child.pid || signalled) return;
    signalled = true;
    try {
      gradleWorkers?.signal("SIGKILL");
      process.kill(-child.pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH")
        failure ??= "process";
    }
  }
  function fail(kind: JavaRunFailure) {
    failure ??= kind;
    stop();
  }
  function send(command: string) {
    if (signalled || child.stdin.destroyed || child.exitCode !== null)
      return false;
    child.stdin.write(`${command}\n`);
    return true;
  }
  const startup = setTimeout(
    () => fail("timeout"),
    gradle ? GRADLE_START_TIMEOUT_MS : JAVA_START_TIMEOUT_MS,
  );
  child.stdin.on("error", () => {
    if (!signalled) fail("process");
  });
  child.on("error", () => fail("process"));
  child.on("exit", stop);
  const decoders = {
    stdout: new StringDecoder("utf8"),
    stderr: new StringDecoder("utf8"),
  };
  const helperErrors = new StringDecoder("utf8");
  child.stderr.on("data", (chunk: Buffer) =>
    events.output("stderr", helperErrors.write(chunk)),
  );
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let frames: JavaFrame[] = [];
  const decode = (value: string) =>
    Buffer.from(value, "base64").toString("utf8");
  lines.on("line", (row: string) => {
    const [kind, ...fields] = row.split("\t");
    switch (kind) {
      case "compiled":
        events.compiled();
        break;
      case "online":
        clearTimeout(startup);
        if (gradle) events.attached();
        break;
      case "stdout":
      case "stderr":
        events.output(
          kind,
          decoders[kind].write(Buffer.from(fields[0], "base64")),
        );
        break;
      case "bound":
        events.bound(Number(fields[0]));
        break;
      case "frame": {
        const line = Number(fields[2]);
        const index = Number(fields[4]);
        if (
          !Number.isSafeInteger(index) ||
          index <= (frames.at(-1)?.index ?? -1)
        ) {
          fail("debugger");
          break;
        }
        frames.push({
          index,
          method: decode(fields[0]),
          source: decode(fields[1]),
          line,
          location:
            fields[3] === "1" && Number.isSafeInteger(line) && line > 0
              ? { session, path: preview.path, line, version: preview.version }
              : undefined,
          variables: [],
        });
        break;
      }
      case "local": {
        const variable = decodeJavaDebugValue(fields);
        if (variable) frames.at(-1)?.variables.push(variable);
        else fail("debugger");
        break;
      }
      case "inspected":
      case "inspectedList":
        values.reply(fields, kind === "inspectedList");
        break;
      case "resumed":
        clearTimeout(resumeTimeout);
        events.resumed();
        break;
      case "paused": {
        if (!fields.length) events.paused({ frames });
        else {
          const [type, caught, threadId, threadName] = fields;
          const wasCaught = caught === "1";
          if (
            fields.length !== 4 ||
            !type ||
            (caught !== "1" && caught !== "0") ||
            !/^-?\d{1,19}$/.test(threadId) ||
            !javaExceptionMatches(preview.exceptionStop, wasCaught)
          ) {
            fail("debugger");
            break;
          }
          events.paused({
            frames,
            exception: {
              type: decode(type),
              caught: wasCaught,
              thread: { id: threadId, name: decode(threadName) },
            },
          });
        }
        frames = [];
        break;
      }
      case "failure":
        fail(
          fields[0] === "compile" || fields[0] === "encoding"
            ? fields[0]
            : gradle && (fields[0] === "gradle" || fields[0] === "breakpoint")
              ? fields[0]
              : "debugger",
        );
        break;
      case "exit":
        exitCode = Number(fields[0]);
        stop();
        break;
      default:
        fail("process");
    }
  });
  const confirmCleanup = async () => {
    const [group, workers] = await Promise.all([
      child.pid === undefined ? true : confirmProcessGroupExited(child.pid),
      gradleWorkers?.confirmExit() ?? true,
    ]);
    return group && workers;
  };
  const completion = new Promise<{
    exitCode?: number;
    error?: JavaRunFailure;
    cleaned: boolean;
  }>((resolve) => {
    child.once("close", () => {
      clearTimeout(startup);
      lines.close();
      events.output("stdout", decoders.stdout.end());
      events.output("stderr", decoders.stderr.end() + helperErrors.end());
      void confirmCleanup().then((cleaned) =>
        resolve({
          exitCode,
          cleaned,
          error: failure ?? (exitCode === undefined ? "process" : undefined),
        }),
      );
    });
  });
  return {
    completion,
    stop,
    confirmCleanup,
    release: () => send("start"),
    attach: () => send("attach"),
    inspect: (reference: number, offset: number, view?: JavaValueView) =>
      values.inspect(send, reference, offset, view),
    move: (action: JavaMove) => {
      if (!send(action)) return false;
      values.resume();
      resumeTimeout = setTimeout(
        () => fail("debugger"),
        JAVA_RESUME_TIMEOUT_MS,
      );
      return true;
    },
  };
}
