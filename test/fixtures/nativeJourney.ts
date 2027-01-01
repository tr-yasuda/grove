import { descendantGroups, killTestGroup } from "./testGroups.ts";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { confirmProcessGroupExited } from "../../src/platform/processGroup.ts";

export async function runNativeJourney(
  script: string,
  args: string[],
  timeoutMs: number,
) {
  const child = spawn(
    process.execPath,
    [
      "--import",
      new URL("./journeyExit.ts", import.meta.url).href,
      script,
      ...args,
    ],
    {
      detached: process.platform !== "win32",
      stdio: "inherit",
    },
  );
  let failure: string | undefined;
  const groups: number[] = [];
  function stopGroup(group: number) {
    try {
      killTestGroup(group);
    } catch {
      failure += " 試験用プロセス群への終了要求に失敗しました。";
    }
  }
  function stop(reason: string) {
    if (
      failure ||
      !child.pid ||
      child.exitCode !== null ||
      child.signalCode !== null
    )
      return;
    failure = reason;
    if (process.platform !== "win32") {
      try {
        groups.push(...descendantGroups(child.pid));
      } catch {
        failure += " 子プロセス一覧を取得できませんでした。";
      }
    }
    groups.push(child.pid);
    for (const group of groups) stopGroup(group);
  }
  const cancel = () => stop(`${script} が中断されました。`);
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  const timer = setTimeout(
    () => stop(`${script} が ${timeoutMs} ms 以内に終了しませんでした。`),
    timeoutMs,
  );
  const [code, signal] = await once(child, "close").finally(() => {
    clearTimeout(timer);
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  });
  if (!failure && code !== 0) {
    failure = `${script} が失敗しました（${signal ?? code}）。`;
    // 試験の Node が終了しても、同じプロセスグループの子は実行を続けられる。
    if (process.platform !== "win32" && child.pid) {
      groups.push(child.pid);
      stopGroup(child.pid);
    }
  }
  if (failure) {
    if (process.platform !== "win32") {
      const exited = await Promise.all(groups.map(confirmProcessGroupExited));
      if (exited.includes(false))
        throw Error(
          failure + " 試験用プロセス群の終了を確認できませんでした。",
        );
    }
    throw Error(failure);
  }
}
