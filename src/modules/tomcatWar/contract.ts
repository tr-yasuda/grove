export type TomcatWarFailure =
  | "war"
  | "tomcat"
  | "jdk"
  | "changed"
  | "busy"
  | "staging"
  | "startup"
  | "deployment"
  | "timeout"
  | "exited"
  | "cleanup";

export type TomcatWarApproval = {
  kind: "ready";
  token: string;
  cwd: string;
  war: string;
  bytes: number;
  digest: string;
  tomcatHome: string;
  tomcatVersion: string;
  java: string;
  javaVersion: string;
};

export type TomcatWarProbe =
  | { kind: "response"; status: number }
  | { kind: "unavailable" }
  | { kind: "changed" }
  | { kind: "busy" };

export type TomcatWarStatus = {
  id: string;
  phase: TomcatWarPhase;
  war: string;
  url?: string;
  http?: TomcatWarProbe;
  error?: TomcatWarFailure;
  log: string;
  clipped: boolean;
};

export const tomcatWarPhases = [
  "stopped",
  "starting",
  "deployed",
  "stopping",
] as const;
export const tomcatWarEvents = ["start", "deploy", "stop", "clean"] as const;
export type TomcatWarPhase = (typeof tomcatWarPhases)[number];
type TomcatWarEvent = (typeof tomcatWarEvents)[number];

export function advanceTomcatWar(
  phase: TomcatWarPhase,
  event: TomcatWarEvent,
  current: boolean,
): TomcatWarPhase {
  if (!current) return phase;
  switch (event) {
    case "start":
      return phase === "stopped" ? "starting" : phase;
    case "deploy":
      return phase === "starting" ? "deployed" : phase;
    case "stop":
      return phase === "stopped" ? phase : "stopping";
    case "clean":
      return "stopped";
  }
}
