import { fork } from "node:child_process";
import { extname, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { confirmProcessGroupExited } from "../../platform/processGroup.ts";
import type { QuarkusDevStatus } from "./contract.ts";
import type { QuarkusGuardianEvent, QuarkusLaunch } from "./guardian.ts";

const MAX_LOG_UNITS = 32 * 1024;
const LOG_DRAIN_MS = 250;
const GUARDIAN_START_LIMIT_MS = 15_000;
const GUARDIAN_STOP_LIMIT_MS = 2_000;

export function appendQuarkusLog(previous: string, chunk: string) {
  const text = previous + chunk;
  const tail = text.slice(-MAX_LOG_UNITS);
  return {
    log: /^[\uDC00-\uDFFF]/u.test(tail) ? tail.slice(1) : tail,
    clipped: text.length > MAX_LOG_UNITS,
  };
}

type Outcome = Pick<QuarkusDevStatus, "error" | "exit">;

export function startQuarkusProcess(
  launch: QuarkusLaunch,
  events: { spawned: () => void; log: (chunk: string) => void },
) {
  const guardian = fork(
    join(import.meta.dirname, `guardian${extname(import.meta.filename)}`),
    [launch.home.path, launch.home.identity],
    {
      cwd: import.meta.dirname,
      execArgv: [],
      detached: true,
      env: {
        PATH: process.env.PATH,
        JAVA_HOME: process.env.JAVA_HOME,
        ELECTRON_RUN_AS_NODE: "1",
        NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE,
      },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  const group = guardian.pid;
  const streams = [guardian.stdout, guardian.stderr];
  const decoders = streams.map(() => new StringDecoder("utf8"));
  streams.forEach((stream, index) =>
    stream?.on("data", (chunk: Buffer) =>
      events.log(decoders[index].write(chunk)),
    ),
  );

  let error: Outcome["error"] = "launch";
  let exit: Outcome["exit"];
  let drain: NodeJS.Timeout | undefined;
  let stopDeadline: NodeJS.Timeout | undefined;
  let finished = false;
  let stopRequested = false;
  const startDeadline = setTimeout(stop, GUARDIAN_START_LIMIT_MS);

  function killGroup() {
    if (group === undefined) return;
    try {
      process.kill(-group, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH")
        guardian.kill("SIGKILL");
    }
  }

  function stop() {
    if (finished || stopRequested) return;
    stopRequested = true;
    if (guardian.connected) guardian.send("stop", () => {});
    stopDeadline = setTimeout(() => {
      killGroup();
      finish();
    }, GUARDIAN_STOP_LIMIT_MS);
  }

  let resolveCompletion: (outcome: Outcome) => void = () => {};
  const completion = new Promise<Outcome>((resolve) => {
    resolveCompletion = resolve;
  });

  function finish() {
    if (finished) return;
    finished = true;
    clearTimeout(startDeadline);
    clearTimeout(stopDeadline);
    clearTimeout(drain);
    for (const stream of streams) stream?.destroy();
    for (const decoder of decoders) events.log(decoder.end());
    resolveCompletion({
      error: error ?? (exit || stopRequested ? undefined : "exited"),
      exit,
    });
  }

  guardian.on("message", (event: QuarkusGuardianEvent) => {
    switch (event.kind) {
      case "spawned":
        if (stopRequested) break;
        error = undefined;
        clearTimeout(startDeadline);
        events.spawned();
        break;
      case "changed":
      case "launch":
        error = event.kind;
        break;
      case "exit":
        exit = { code: event.code, signal: event.signal };
        break;
    }
  });
  guardian.once("error", () => {
    killGroup();
    finish();
  });
  guardian.once("exit", () => {
    killGroup();
    if (!finished) drain = setTimeout(() => finish(), LOG_DRAIN_MS);
  });
  guardian.once("close", () => finish());

  guardian.send(launch, (error) => {
    if (error) stop();
  });
  return {
    stop,
    completion,
    confirmExit: () =>
      group === undefined
        ? Promise.resolve(true)
        : confirmProcessGroupExited(group),
  };
}
