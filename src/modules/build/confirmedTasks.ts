import { randomUUID } from "node:crypto";
import { withSnapshot } from "../../git.ts";
import type { Session, Store } from "../../store.ts";
import { findWorktreeJob, presentJob, type Job } from "./jobs.ts";
import { TaskDefinitionChanged } from "./LocalJob.ts";
import {
  findGradleDependencyJob,
  type GradleDependencyQuery,
} from "./gradleDependencies.ts";

type TaskPreview = {
  cwd: string;
  tree: string;
  job: Job;
  confirmation?: string;
  karma?: true;
};

export class GradleConfirmations {
  private pending?: {
    id: string;
    sequence?: number;
    query: GradleDependencyQuery;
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
    query: GradleDependencyQuery,
    discover: () => Promise<TaskPreview | undefined>,
    sequence?: number,
  ) {
    this.reset();
    const generation = this.generation;
    const preview = await discover();
    if (!preview || this.generation !== generation) return;
    const confirmation = randomUUID();
    this.pending = { id, sequence, query, preview, confirmation };
    return { ...preview, confirmation };
  }

  cancel(id: string, confirmation: string) {
    if (this.pending?.id === id && this.pending.confirmation === confirmation)
      this.reset();
  }

  consume(id: string, confirmation: string | undefined, sequence?: number) {
    const pending = this.pending;
    if (
      pending?.id !== id ||
      pending.confirmation !== confirmation ||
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
    gradleDependency?: GradleDependencyQuery,
  ) => void,
) {
  function taskFromHistory(id: string, sequence: number) {
    const result = store.jobResult(id, sequence);
    if (!result?.taskKey) throw Error("このタスク結果は再実行できません。");
    return {
      key: result.taskKey,
      gradleDependency: result.gradleDependencies?.query,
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

  return {
    previewGradleDependencies: (id: string, query: GradleDependencyQuery) =>
      gradleConfirmations.preview(id, query, () =>
        previewTask(id, (cwd) => findGradleDependencyJob(cwd, query)),
      ),
    cancelGradleConfirmation: (id: string, confirmation: string) =>
      gradleConfirmations.cancel(id, confirmation),
    runGradleDependencies: (id: string, confirmation: string) => {
      const { preview, query } = gradleConfirmations.consume(id, confirmation);
      run(id, preview.job.key, preview.tree, preview.job.moduleVersion, query);
    },
    previewTaskRerun: async (id: string, sequence: number) => {
      const { key, gradleDependency, karma } = taskFromHistory(id, sequence);
      if (!gradleDependency) {
        const preview = await previewTask(id, (cwd) =>
          findWorktreeJob(cwd, key),
        );
        return preview && karma ? { ...preview, karma } : preview;
      }
      return gradleConfirmations.preview(
        id,
        gradleDependency,
        () =>
          previewTask(id, async (cwd) => {
            const job = await findGradleDependencyJob(cwd, gradleDependency);
            if (job?.key === key) return job;
          }),
        sequence,
      );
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
      if (previous.gradleDependency) {
        const { preview, query } = gradleConfirmations.consume(
          id,
          gradleConfirmation,
          sequence,
        );
        run(
          id,
          preview.job.key,
          { rerunTree: preview.tree },
          preview.job.moduleVersion,
          query,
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
