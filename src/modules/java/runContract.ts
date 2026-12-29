import { z } from "zod";
import type { GradleDebugPreview } from "./gradleDebugContract.ts";
import type { WorktreeLocation } from "../editor/location.ts";

const MAX_ARGUMENT_BYTES = 32 * 1024;
const MAX_BREAKPOINTS = 50;
const javaExceptionStop = z.enum(["off", "uncaught", "caught", "all"]);
export const javaRunOptions = z
  .strictObject({
    mode: z.enum(["run", "debug"]),
    args: z
      .array(
        z
          .string()
          .max(MAX_ARGUMENT_BYTES)
          .refine((arg) => !/[\0\uD800-\uDFFF]/u.test(arg)),
      )
      .max(100)
      .refine(
        (args) =>
          args.reduce((size, arg) => size + Buffer.byteLength(arg) + 1, 0) <=
          MAX_ARGUMENT_BYTES,
      ),
    breakpoints: z
      .array(
        z
          .int()
          .positive()
          .max(8 * 1024 * 1024),
      )
      .max(MAX_BREAKPOINTS),
    exceptionStop: javaExceptionStop.optional(),
    version: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .refine(
    ({ mode, breakpoints, exceptionStop }) =>
      mode === "debug" ||
      (breakpoints.length === 0 && (!exceptionStop || exceptionStop === "off")),
  );
export const javaMove = z.enum(["continue", "over", "into", "out"]);
export type JavaMove = z.infer<typeof javaMove>;
export type JavaExceptionStop = z.infer<typeof javaExceptionStop>;
export function javaExceptionMatches(
  stop: JavaExceptionStop | undefined,
  caught: boolean,
): boolean {
  return stop === "all" || stop === (caught ? "caught" : "uncaught");
}
export type JavaRunOptions = z.infer<typeof javaRunOptions>;
export type JavaRunFailure =
  | "changed"
  | "jdk"
  | "encoding"
  | "busy"
  | "compile"
  | "debugger"
  | "inspectionTimeout"
  | "process"
  | "timeout"
  | "cleanup"
  | "gradle"
  | "breakpoint";
export type JavaRunPreview = JavaRunOptions & {
  approval: string;
  path: string;
  cwd: string;
  executable: string;
  jdk: string;
  gradle?: GradleDebugPreview;
};
export const javaPhases = [
  "idle",
  "review",
  "compiling",
  "running",
  "paused",
  "stopping",
  "finished",
  "connecting",
] as const;
export const javaEvents = [
  "approve",
  "compiled",
  "pause",
  "exceptionPause",
  "move",
  "stop",
  "cleaned",
  "launchGradle",
  "attachGradle",
] as const;
export type JavaPhase = (typeof javaPhases)[number];
export type JavaEvent = (typeof javaEvents)[number];
export const MAX_JAVA_VALUE_REFERENCES = 1024;
export const MAX_JAVA_VALUE_PAGE_SIZE = 24;
export const javaValueReference = z
  .int()
  .positive()
  .max(MAX_JAVA_VALUE_REFERENCES);
export const javaValueOffset = z.int().nonnegative().max(2_147_483_647);
export const javaValueView = z.literal("fields");
export type JavaValueView = z.infer<typeof javaValueView>;

export function mayInspectJavaValue(
  phase: JavaPhase,
  sameExecution: boolean,
  samePause: boolean,
) {
  return phase === "paused" && sameExecution && samePause;
}

export type JavaDebugValue = {
  name: string;
  value: string;
  reference?: number;
  referenceLimited?: boolean;
  declaringType?: string;
};

export type JavaValueInspection =
  | {
      kind: "values";
      values: JavaDebugValue[];
      nextOffset?: number;
      listElements?: true;
    }
  | { kind: "unavailable" | "busy" | "stale" };

export type JavaFrame = {
  index: number;
  method: string;
  source: string;
  line: number;
  location?: WorktreeLocation;
  variables: JavaDebugValue[];
};
export type JavaException = {
  type: string;
  caught: boolean;
  thread: { id: string; name: string };
};
export type JavaPause = {
  id: string;
  frames: JavaFrame[];
  exception?: JavaException;
};
export type JavaRunState = {
  id: string;
  path: string;
  mode: JavaRunOptions["mode"];
  phase: Exclude<JavaPhase, "idle" | "review">;
  stdout: string;
  stderr: string;
  clipped: boolean;
  breakpoints: { line: number; bound: boolean }[];
  gradle?: { task: string; test: string };
  pause?: JavaPause;
  stopped?: boolean;
  resuming?: true;
  exitCode?: number;
  error?: JavaRunFailure;
};

export function advanceJavaRun(
  phase: JavaPhase,
  event: JavaEvent,
  current: boolean,
  valid: boolean,
): JavaPhase {
  if (!current) return phase;
  switch (event) {
    case "approve":
      return phase === "review" && valid ? "compiling" : phase;
    case "compiled":
      return phase === "compiling" ? (valid ? "running" : "stopping") : phase;
    case "launchGradle":
      return phase === "compiling"
        ? valid
          ? "connecting"
          : "stopping"
        : phase;
    case "attachGradle":
      return phase === "connecting" ? (valid ? "running" : "stopping") : phase;
    case "pause":
      return phase === "running" ? "paused" : phase;
    case "exceptionPause":
      return phase === "running" && valid ? "paused" : phase;
    case "move":
      return phase === "paused" && valid ? "running" : phase;
    case "stop":
      return phase === "compiling" ||
        phase === "connecting" ||
        phase === "running" ||
        phase === "paused"
        ? "stopping"
        : phase;
    case "cleaned":
      return phase === "stopping" && valid ? "finished" : phase;
  }
}
