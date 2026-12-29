import { z } from "zod";
import type { WorktreeLocation } from "../editor/location.ts";

const nodeExceptionPauseMode = z.enum(["none", "uncaught", "all"]);
export type NodeExceptionPauseMode = z.infer<typeof nodeExceptionPauseMode>;

const scriptVersion = z.string().regex(/^[a-f0-9]{64}$/);
const scriptArgs = z
  .array(
    z
      .string()
      .max(1024)
      .refine((arg) => !/[\0\uD800-\uDFFF]/u.test(arg)),
  )
  .max(64);

export type ShellInterpreter = "sh" | "bash";
export type ScriptInterpreter = ShellInterpreter | "groovy";
export type ScriptRunner = "node" | "shell" | "groovy";
export const scriptRunOptions = z.strictObject({
  version: scriptVersion,
  args: scriptArgs,
});
export type ScriptRunOptions = z.input<typeof scriptRunOptions>;

export const nodeRunOptions = z
  .strictObject({
    version: scriptVersion,
    mode: z.enum(["run", "debug", "cpu"]),
    args: scriptArgs,
    breakpoints: z.array(z.int().positive()).max(32),
    pauseOnExceptions: nodeExceptionPauseMode.default("none"),
  })
  .refine(
    ({ mode, breakpoints, pauseOnExceptions }) =>
      mode === "debug" ||
      (breakpoints.length === 0 && pauseOnExceptions === "none"),
  );

export type NodeRunOptions = z.input<typeof nodeRunOptions>;
export type NodeRunFailure =
  | "unavailable"
  | "changed"
  | "busy"
  | "failed"
  | "inspector"
  | "exceptionSettings"
  | "sourceChanged"
  | "lineSeparators"
  | "shellShebang"
  | "shellBom"
  | "groovyBom";
export type NodeRunPreview = Pick<
  z.output<typeof nodeRunOptions>,
  "mode" | "args" | "breakpoints" | "pauseOnExceptions"
> & {
  kind: "ready";
  token: string;
  path: string;
  cwd: string;
  executable: string;
  interpreter?: ScriptInterpreter;
};

export type NodeRunPhase =
  | "idle"
  | "starting"
  | "running"
  | "paused"
  | "moving"
  | "stopping"
  | "finished";
export type NodeRunEvent =
  | "start"
  | "ready"
  | "pause"
  | "move"
  | "resume"
  | "stop"
  | "close";

export const nodeDebugMove = z.enum([
  "resume",
  "stepOver",
  "stepInto",
  "stepOut",
]);
export type NodeDebugMove = z.infer<typeof nodeDebugMove>;
export type NodeBreakpoint = { line: number; bound: boolean };
export type NodeFrameValuesUnavailable = "otherContext" | "readerUnavailable";
export type NodeDebugPause = {
  id: string;
  reason?: "exception" | "promiseRejection";
  frames: {
    functionName: string;
    label: string;
    line: number;
    location?: WorktreeLocation;
    valuesUnavailable?: NodeFrameValuesUnavailable;
  }[];
};
export type NodeProperty = {
  name: string;
  value: string;
  handle?: string;
  unavailable?:
    | "proxy"
    | "accessor"
    | "growableBuffer"
    | "indexedLimit"
    | "lazyStack"
    | "referenceLimit"
    | "unreadable";
};
export type NodeProperties = {
  properties: NodeProperty[];
  truncated: boolean;
  unavailable?: "indexedLimit" | "readFailed";
};
export type NodeVariable = NodeProperty & { scope: string };

export type NodeCpuFrame = {
  functionName: string;
  label: string;
  line: number;
  samples: number;
  location?: WorktreeLocation;
};

export type NodeCpuProfile =
  | { kind: "ready"; totalSamples: number; frames: NodeCpuFrame[] }
  | { kind: "discarded" | "unavailable" };

export function profileOnClose(
  mode: NodeRunOptions["mode"],
  current: boolean,
  cancelled: boolean,
  signalled: boolean,
  captured: boolean,
): "none" | NodeCpuProfile["kind"] {
  if (mode !== "cpu" || !current) return "none";
  if (cancelled || signalled) return "discarded";
  return captured ? "ready" : "unavailable";
}

export type NodeRunState = {
  id: string;
  path: string;
  mode: NodeRunOptions["mode"];
  interpreter?: ScriptInterpreter;
  phase: NodeRunPhase;
  stdout: string;
  stderr: string;
  clipped: boolean;
  breakpoints?: NodeBreakpoint[];
  pause?: NodeDebugPause;
  stopped?: boolean;
  stopFailed?: "signal" | "confirmation";
  cpuProfile?: NodeCpuProfile;
  cpuProfileDiscardRequested?: boolean;
  exitCode?: number | null;
  exitSignal?: string | null;
  error?: NodeRunFailure;
};

export type ScriptGroupSignal = "untried" | "denied" | "complete";
export type ScriptStopTrigger = "request" | "exit";

export function canSignalScriptGroup(
  leaderExited: boolean,
  signal: ScriptGroupSignal,
  trigger: ScriptStopTrigger,
) {
  if (trigger === "exit") return leaderExited && signal === "untried";
  // A group number can be reused after the leader's exit.
  return !leaderExited && signal !== "complete";
}

export function advanceNodeRun(
  phase: NodeRunPhase,
  current: boolean,
  pauseMatches: boolean,
  event: NodeRunEvent,
): NodeRunPhase {
  if (event === "start" && (phase === "idle" || phase === "finished"))
    return "starting";
  if (!current) return phase;
  switch (event) {
    case "ready":
      return phase === "starting" ? "running" : phase;
    case "pause":
      return phase === "starting" || phase === "running" || phase === "moving"
        ? "paused"
        : phase;
    case "move":
      return phase === "paused" && pauseMatches ? "moving" : phase;
    case "resume":
      return phase === "moving" ? "running" : phase;
    case "stop":
      return phase === "idle" || phase === "finished" ? phase : "stopping";
    case "close":
      return phase === "stopping" ? "finished" : phase;
    default:
      return phase;
  }
}
