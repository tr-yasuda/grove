export type QuarkusDevFailure =
  | "platform"
  | "pom"
  | "parentPom"
  | "maven"
  | "inputs"
  | "jdk"
  | "changed"
  | "busy"
  | "launch"
  | "exited"
  | "cleanup";

export type QuarkusDevApproval = {
  kind: "ready";
  token: string;
  cwd: string;
  executable: string;
  args: string[];
  java: string;
  javaVersion: string;
  inputs: string[];
};

export const quarkusDevPhases = [
  "stopped",
  "starting",
  "running",
  "stopping",
] as const;
export const quarkusDevEvents = [
  "reserve",
  "reset",
  "spawn",
  "stop",
  "clean",
] as const;
type QuarkusDevPhase = (typeof quarkusDevPhases)[number];
type QuarkusDevEvent = (typeof quarkusDevEvents)[number];

export type QuarkusDevStatus = {
  id: string;
  phase: QuarkusDevPhase;
  log: string;
  clipped: boolean;
  error?: QuarkusDevFailure;
  exit?: { code: number | null; signal: string | null };
};

export function advanceQuarkusDev(
  phase: QuarkusDevPhase,
  event: QuarkusDevEvent,
  current: boolean,
  verified: boolean,
): QuarkusDevPhase {
  if (!current) return phase;
  switch (event) {
    case "reserve":
      return phase === "stopped" ? "starting" : phase;
    case "reset":
      return phase === "starting" ? "stopping" : phase;
    case "spawn":
      return phase === "starting" && verified ? "running" : phase;
    case "stop":
      return phase === "stopped" ? phase : "stopping";
    case "clean":
      return verified ? "stopped" : phase;
  }
}
