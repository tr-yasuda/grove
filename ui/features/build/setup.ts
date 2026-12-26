import type { Job } from "../../../src/modules/build/jobs.ts";

export type SetupStep = Pick<Job, "key" | "command" | "modulePath">;

// Commands are labels only. Never turn saved text or a changed script into argv.
export function restoreSetup(value: unknown): SetupStep[] {
  if (!Array.isArray(value)) return [];
  const steps = new Map<string, SetupStep>();
  for (const candidate of value) {
    if (
      candidate &&
      typeof candidate === "object" &&
      typeof candidate.key === "string" &&
      typeof candidate.command === "string"
    )
      steps.set(candidate.key, {
        key: candidate.key,
        command: candidate.command,
        ...(typeof candidate.modulePath === "string" && {
          modulePath: candidate.modulePath,
        }),
      });
  }
  return [...steps.values()];
}
export function resolveStep(step: SetupStep, jobs: Job[]) {
  return jobs.find(
    (job) =>
      job.key === step.key &&
      job.command === step.command &&
      job.modulePath === step.modulePath,
  );
}
export function editSetup(
  steps: SetupStep[],
  step: SetupStep,
  operation: "add" | "up" | "remove",
) {
  const index = steps.findIndex((candidate) => candidate.key === step.key);
  if (operation === "add")
    return index >= 0
      ? steps
      : [
          ...steps,
          {
            key: step.key,
            command: step.command,
            ...(step.modulePath && { modulePath: step.modulePath }),
          },
        ];
  if (operation === "remove")
    return steps.filter((candidate) => candidate.key !== step.key);
  if (index <= 0) return steps;
  const next = steps.slice();
  [next[index - 1], next[index]] = [next[index], next[index - 1]];
  return next;
}
