import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const COMMIT_KILL_GRACE_MS = 100;

export class CommitProcessInterrupted extends Error {
  readonly groupExited: boolean;

  constructor(groupExited: boolean) {
    super("コミットの Git プロセスの応答が途切れました。");
    this.groupExited = groupExited;
  }
}

export async function runCommitProcess(
  launcher: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  input: string | Buffer | undefined,
  timeout: number,
) {
  const child = spawn(launcher, args, {
    cwd,
    env,
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
  });
  function signalGroup(signal: NodeJS.Signals | 0) {
    if (!child.pid) return false;
    try {
      process.kill(-child.pid, signal);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
      return true;
    }
  }
  let escalation: Promise<void> | undefined;
  const deadline = setTimeout(() => {
    if (!signalGroup("SIGTERM")) return;
    escalation = new Promise<void>((resolve) => {
      setTimeout(() => {
        signalGroup("SIGKILL");
        resolve();
      }, COMMIT_KILL_GRACE_MS);
    });
  }, timeout);
  const closed = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  try {
    const [status] = await Promise.allSettled([
      closed,
      pipeline(Readable.from(input === undefined ? [] : [input]), child.stdin),
    ]);
    if (escalation) {
      await escalation;
      throw new CommitProcessInterrupted(!signalGroup(0));
    }
    if (status.status === "rejected") throw status.reason;
    if (status.value === null)
      throw new CommitProcessInterrupted(!signalGroup(0));
    if (status.value !== 0)
      throw Object.assign(Error("Git のコミットに失敗しました。"), {
        code: status.value,
      });
    return Buffer.alloc(0);
  } finally {
    clearTimeout(deadline);
  }
}
