import { withSnapshot } from "../../git.ts";
import type { Session, Store } from "../../store.ts";
import { findWorktreeJob, presentJob, type Job } from "./jobs.ts";
import { TaskDefinitionChanged } from "./LocalJob.ts";

export function taskRerunApi(
  store: Store,
  requireIdleSession: (id: string) => Session,
  run: (id: string, key: string, tree: string, moduleVersion?: string) => void,
) {
  function taskKeyFromHistory(id: string, sequence: number) {
    const key = store.jobResult(id, sequence)?.taskKey;
    if (!key) throw Error("このタスク結果は再実行できません。");
    return key;
  }

  return {
    previewTaskRerun: async (id: string, sequence: number) => {
      const { cwd, repo } = requireIdleSession(id);
      const key = taskKeyFromHistory(id, sequence);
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
            const discovered = await findWorktreeJob(cwd, key);
            if (!discovered) throw new TaskDefinitionChanged();
            job = presentJob(discovered);
          },
        );
      } catch (error) {
        if (!(error instanceof TaskDefinitionChanged)) throw error;
      }
    },
    rerunTask: (
      id: string,
      sequence: number,
      key: string,
      tree: string,
      moduleVersion?: string,
    ) => {
      if (key !== taskKeyFromHistory(id, sequence))
        throw Error("タスク結果が確認した内容と一致しません。");
      run(id, key, tree, moduleVersion);
    },
  };
}
