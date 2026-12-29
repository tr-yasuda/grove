import {
  findGradleDependencyJob,
  type GradleDependencyQuery,
} from "./gradleDependencies.ts";
import { findGradleTaskJob, type GradleTaskQuery } from "./gradleTask.ts";

export type GradleSelection =
  | { kind: "dependencies"; query: GradleDependencyQuery }
  | { kind: "task"; query: GradleTaskQuery };

export function findSelectedGradleJob(
  root: string,
  selection: GradleSelection,
) {
  return selection.kind === "task"
    ? findGradleTaskJob(root, selection.query)
    : findGradleDependencyJob(root, selection.query);
}
