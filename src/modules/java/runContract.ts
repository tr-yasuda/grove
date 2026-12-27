import { z } from "zod";
import type { WorktreeLocation } from "../editor/location.ts";

const MAX_ARGUMENT_BYTES = 32 * 1024;
const MAX_BREAKPOINTS = 50;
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
    version: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .refine(
    ({ mode, breakpoints }) => mode === "debug" || breakpoints.length === 0,
  );
export const javaMove = z.enum(["continue", "over", "into", "out"]);
export type JavaMove = z.infer<typeof javaMove>;
export type JavaRunOptions = z.infer<typeof javaRunOptions>;
export type JavaRunFailure =
  | "changed"
  | "jdk"
  | "encoding"
  | "busy"
  | "compile"
  | "debugger"
  | "process"
  | "timeout"
  | "cleanup";
export type JavaRunPreview = JavaRunOptions & {
  approval: string;
  path: string;
  cwd: string;
  executable: string;
  jdk: string;
};
export const javaPhases = [
  "idle",
  "review",
  "compiling",
  "running",
  "paused",
  "stopping",
  "finished",
] as const;
export const javaEvents = [
  "approve",
  "compiled",
  "pause",
  "move",
  "stop",
  "cleaned",
] as const;
export type JavaPhase = (typeof javaPhases)[number];
export type JavaEvent = (typeof javaEvents)[number];
export type JavaFrame = {
  method: string;
  source: string;
  line: number;
  location?: WorktreeLocation;
  variables: { name: string; value: string }[];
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
  pause?: { id: string; frames: JavaFrame[] };
  stopped?: boolean;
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
    case "pause":
      return phase === "running" ? "paused" : phase;
    case "move":
      return phase === "paused" && valid ? "running" : phase;
    case "stop":
      return phase === "compiling" || phase === "running" || phase === "paused"
        ? "stopping"
        : phase;
    case "cleaned":
      return phase === "stopping" && valid ? "finished" : phase;
  }
}
