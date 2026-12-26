import { withSnapshot } from "../../git.ts";
import type { Session, Store } from "../../store.ts";
import { availableJobs } from "./jobs.ts";

export function taskRerunApi(
  store: Store,
  requireIdleSession: (id: string) => Session,
  run: (id: string, key: string, tree: string) => void,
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
      return withSnapshot(cwd, repo, async (tree) => {
        const job = (await availableJobs(cwd)).find((task) => task.key === key);
        requireIdleSession(id);
        if (!job) return;
        return { cwd, tree, job };
      });
    },
    rerunTask: (id: string, sequence: number, key: string, tree: string) => {
      if (key !== taskKeyFromHistory(id, sequence))
        throw Error("タスク結果が確認した内容と一致しません。");
      run(id, key, tree);
    },
  };
}
