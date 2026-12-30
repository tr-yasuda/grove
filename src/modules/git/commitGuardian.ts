import { spawn } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { confirmProcessGroupExited } from "../../platform/processGroup.ts";
import type { CommitGuardianMessage, CommitLaunch } from "./commitProcess.ts";
import { ownsStagedCommitLock } from "./stagedCommitIndex.ts";

const COMMIT_KILL_GRACE_MS = 100;

function publish(message: CommitGuardianMessage) {
  if (!process.connected) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    process.send?.(message, (error) => resolve(!error));
  });
}

function signalGroup(pid: number, signal: NodeJS.Signals) {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

async function terminateGroup(pid: number, directory: string) {
  signalGroup(pid, "SIGTERM");
  await delay(COMMIT_KILL_GRACE_MS);
  signalGroup(pid, "SIGKILL");
  if (!(await confirmProcessGroupExited(pid))) return;
  const original = await readFile(join(directory, "original-path"), "utf8");
  if (await ownsStagedCommitLock(original, directory))
    await rm(original + ".lock");
  if (!process.connected) await rm(directory, { recursive: true, force: true });
}

async function superviseCommit({
  launcher,
  args,
  input,
  timeout,
}: CommitLaunch) {
  const { ELECTRON_RUN_AS_NODE: _guardianAsNode, ...environment } = process.env;
  const child = spawn(launcher, args, {
    env: environment,
    detached: true,
    stdio: ["pipe", "ignore", "ignore", "pipe", "pipe"],
  });
  const directory = dirname(launcher);
  const messageInput = child.stdin;
  const readiness = child.stdio[3];
  const permission = child.stdio[4];
  let canAuthorize = false;
  let authorized = false;
  let expiration: Promise<void> | undefined;
  const closed = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  const deadline = setTimeout(() => {
    if (child.pid)
      expiration = terminateGroup(child.pid, directory).catch(() => {});
  }, timeout);

  function denyIfUnclaimed() {
    if (!authorized) permission?.destroy();
  }
  function authorize(value: unknown) {
    if (
      value !== "commit" ||
      !canAuthorize ||
      authorized ||
      expiration ||
      !(permission instanceof Writable)
    )
      return;
    authorized = true;
    permission.end("commit\n");
  }
  async function publishReadiness() {
    try {
      if (
        messageInput &&
        readiness instanceof Readable &&
        permission instanceof Writable
      ) {
        let notice = "";
        for await (const chunk of readiness) {
          notice += String(chunk);
          if (!"locked\n".startsWith(notice)) return;
        }
        canAuthorize = notice === "locked\n";
        if (canAuthorize && (await publish({ kind: "locked" }))) return;
      }
      canAuthorize = false;
    } finally {
      readiness?.destroy();
      if (!canAuthorize || !process.connected) denyIfUnclaimed();
    }
  }
  permission?.on("error", () => {});
  process.on("message", authorize);
  process.once("disconnect", denyIfUnclaimed);
  if (!process.connected) denyIfUnclaimed();
  try {
    const [status] = await Promise.allSettled([
      closed,
      messageInput &&
        pipeline(
          Readable.from(input === undefined ? [] : [input]),
          messageInput,
        ),
      publishReadiness(),
    ]);
    if (expiration) {
      await expiration;
      return null;
    }
    return status.status === "fulfilled" ? status.value : null;
  } finally {
    clearTimeout(deadline);
    process.off("disconnect", denyIfUnclaimed);
    process.off("message", authorize);
    readiness?.destroy();
    permission?.destroy();
  }
}

process.once("message", (launch: CommitLaunch) => {
  void superviseCommit(launch)
    .then(
      (code) => publish({ kind: "finished", code }),
      () => publish({ kind: "finished", code: null }),
    )
    .finally(() => {
      if (process.connected) process.disconnect?.();
    });
});
