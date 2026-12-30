import type { JavaRunState } from "../java/runContract.ts";
import type { NodeRunState, ScriptRunner } from "../nodeRun/contract.ts";

export type RunningProgramDetails = {
  executionId: string;
  runner: ScriptRunner | "java" | "gradle";
  mode: NodeRunState["mode"];
  phase: Exclude<
    NodeRunState["phase"] | JavaRunState["phase"],
    "idle" | "finished"
  >;
  path: string;
  gradle?: { task: string; test: string };
};

export type RunningProgram = RunningProgramDetails & {
  sessionId: string;
  sessionName: string;
  worktree: string;
};
