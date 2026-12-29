import { randomUUID } from "node:crypto";
import { withSnapshot } from "../../git.ts";
import type { Session, Store } from "../../store.ts";
import { findWorktreeJob, presentJob, type Job } from "./jobs.ts";
import { TaskDefinitionChanged } from "./LocalJob.ts";
import type { GradleDependencyQuery } from "./gradleDependencies.ts";
import type { GradleTaskQuery } from "./gradleTask.ts";
import {
  findSelectedGradleJob,
  type GradleSelection,
} from "./gradleSelection.ts";

type TaskPreview = {
  cwd: string;
  tree: string;
  job: Job;
  confirmation?: string;
  karma?: true;
  gradleTask?: true;
};

export class GradleConfirmations {
  private pending?: {
    id: string;
    sequence?: number;
    selection: GradleSelection;
    preview: TaskPreview;
    confirmation: string;
  };
  private generation = 0;

  reset() {
    this.generation++;
    this.pending = undefined;
  }

  async preview(
    id: string,
    selection: GradleSelection,
    discover: () => Promise<TaskPreview | undefined>,
    sequence?: number,
  ) {
    this.reset();
    const generation = this.generation;
    const preview = await discover();
    if (!preview || this.generation !== generation) return;
    const confirmation = randomUUID();
    this.pending = { id, sequence, selection, preview, confirmation };
    return {
      ...preview,
      confirmation,
      ...(selection.kind === "task" && { gradleTask: true as const }),
    };
  }

  cancel(id: string, confirmation: string) {
    if (this.pending?.id === id && this.pending.confirmation === confirmation)
      this.reset();
  }

  consume(
    id: string,
    confirmation: string | undefined,
    kind: GradleSelection["kind"],
    sequence?: number,
  ) {
    const pending = this.pending;
    if (
      pending?.id !== id ||
      pending.confirmation !== confirmation ||
      pending.selection.kind !== kind ||
      pending.sequence !== sequence
    )
      throw Error("Gradle の実行内容を確認し直してください。");
    this.reset();
    return pending;
  }
}

export function confirmedTaskApi(
  store: Store,
  gradleConfirmations: GradleConfirmations,
  requireIdleSession: (id: string) => Session,
  run: (
    id: string,
    key: string,
    startTree: string | { rerunTree: string; karma?: true },
    moduleVersion?: string,
    gradleSelection?: GradleSelection,
  ) => void,
) {
  function taskFromHistory(id: string, sequence: number) {
    const result = store.jobResult(id, sequence);
    if (!result?.taskKey) throw Error("このタスク結果は再実行できません。");
    const gradle: GradleSelection | undefined = result.gradleTask
      ? { kind: "task", query: result.gradleTask }
      : result.gradleDependencies && {
          kind: "dependencies",
          query: result.gradleDependencies.query,
        };
    return {
      key: result.taskKey,
      gradle,
      karma: result.karma ? (true as const) : undefined,
    };
  }

  async function previewTask(
    id: string,
    discover: (cwd: string) => ReturnType<typeof findWorktreeJob>,
  ): Promise<TaskPreview | undefined> {
    const { cwd, repo } = requireIdleSession(id);
    let job: Job | undefined;
    try {
      return await withSnapshot(
        cwd,
        repo,
        async (tree) => {
          requireIdleSession(id);
          if (job) return { cwd, tree, job };
        },
        async () => {
          const discovered = await discover(cwd);
          if (!discovered) throw new TaskDefinitionChanged();
          job = presentJob(discovered);
        },
      );
    } catch (error) {
      if (!(error instanceof TaskDefinitionChanged)) throw error;
    }
  }

  function previewGradle(
    id: string,
    selection: GradleSelection,
    history?: { key: string; sequence: number },
  ) {
    return gradleConfirmations.preview(
      id,
      selection,
      () =>
        previewTask(id, async (cwd) => {
          const job = await findSelectedGradleJob(cwd, selection);
          if (!history || job?.key === history.key) return job;
        }),
      history?.sequence,
    );
  }

  function runGradle(
    id: string,
    confirmation: string,
    kind: GradleSelection["kind"],
  ) {
    const { preview, selection } = gradleConfirmations.consume(
      id,
      confirmation,
      kind,
    );
    run(
      id,
      preview.job.key,
      preview.tree,
      preview.job.moduleVersion,
      selection,
    );
  }

  return {
    previewGradleDependencies: (id: string, query: GradleDependencyQuery) =>
      previewGradle(id, { kind: "dependencies", query }),
    previewGradleTask: (id: string, query: GradleTaskQuery) =>
      previewGradle(id, { kind: "task", query }),
    cancelGradleConfirmation: (id: string, confirmation: string) =>
      gradleConfirmations.cancel(id, confirmation),
    runGradleDependencies: (id: string, confirmation: string) =>
      runGradle(id, confirmation, "dependencies"),
    runGradleTask: (id: string, confirmation: string) =>
      runGradle(id, confirmation, "task"),
    previewTaskRerun: async (id: string, sequence: number) => {
      const { key, gradle, karma } = taskFromHistory(id, sequence);
      if (gradle) return previewGradle(id, gradle, { key, sequence });
      const preview = await previewTask(id, (cwd) => findWorktreeJob(cwd, key));
      return preview && karma ? { ...preview, karma } : preview;
    },
    rerunTask: (
      id: string,
      sequence: number,
      key: string,
      tree: string,
      moduleVersion?: string,
      gradleConfirmation?: string,
    ) => {
      const previous = taskFromHistory(id, sequence);
      if (key !== previous.key)
        throw Error("タスク結果が確認した内容と一致しません。");
      if (previous.gradle) {
        const { preview, selection } = gradleConfirmations.consume(
          id,
          gradleConfirmation,
          previous.gradle.kind,
          sequence,
        );
        run(
          id,
          preview.job.key,
          { rerunTree: preview.tree },
          preview.job.moduleVersion,
          selection,
        );
      } else
        run(
          id,
          key,
          { rerunTree: tree, ...(previous.karma && { karma: previous.karma }) },
          moduleVersion,
        );
    },
  };
}
