// Order is part of the encoding shared with Lifecycle.qnt and Grove.lean.
export const phases = [
  "ready",
  "running",
  "waiting",
  "completed",
  "failed",
  "interrupted",
] as const;
export const sessionEvents = [
  "start",
  "ask",
  "answer",
  "complete",
  "fail",
  "cancel",
  "restart",
  "invalidReply",
] as const;
export type SessionPhase = (typeof phases)[number];
export type SessionEvent = (typeof sessionEvents)[number];

export function advance(
  phase: SessionPhase,
  event: SessionEvent,
): SessionPhase {
  const active = phase === "running" || phase === "waiting";
  switch (event) {
    case "start":
      return active ? phase : "running";
    case "ask":
      return phase === "running" ? "waiting" : phase;
    case "answer":
      return phase === "waiting" ? "running" : phase;
    case "complete":
      return active ? "completed" : phase;
    case "fail":
      return active ? "failed" : phase;
    case "cancel":
    case "restart":
      return active ? "interrupted" : phase;
    case "invalidReply":
      return phase;
  }
}
