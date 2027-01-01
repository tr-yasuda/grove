import { isMainThread } from "node:worker_threads";
import { stopDescendants } from "./testGroups.ts";

// 異常終了後は、ランチャーから別グループの子を試験に結びつけられない。
if (isMainThread)
  process.once("exit", (code) => {
    if (code === 0) return;
    try {
      stopDescendants(process.pid);
    } catch {
      process.stderr.write("試験用プロセス群の終了を確認できませんでした。\n");
    }
  });
