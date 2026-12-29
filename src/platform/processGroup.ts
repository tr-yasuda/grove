import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
const SETTLE_MS = 3_000;
const POLL_MS = 75;

async function hasLiveLinuxGroup(group: number) {
  for (const directory of await readdir("/proc")) {
    if (!/^\d+$/.test(directory)) continue;
    let stat: string;
    try {
      stat = await readFile(`/proc/${directory}/stat`, "utf8");
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      // procfs can return ESRCH when the process is reaped after open().
      if (code === "ENOENT" || code === "ESRCH") continue;
      throw error;
    }
    // comm is parenthesized and may contain spaces and closing parentheses.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const [state, , processGroup] = fields;
    // 第20フィールドは終了したリーダー自身も数える。残りのスレッドはポートを保持し得る。
    const numThreads = Number(fields[17]);
    if (
      Number(processGroup) === group &&
      ((state !== "Z" && state !== "X") || numThreads > 1)
    )
      return true;
  }
  return false;
}

async function hasLiveMacGroup(group: number) {
  const { stdout } = await exec("/bin/ps", ["-ax", "-o", "pgid=,stat="], {
    encoding: "utf8",
    timeout: 1_000,
    maxBuffer: 512 * 1024,
    env: { LC_ALL: "C" },
  });
  return stdout.split("\n").some((line) => {
    const [pgid, state] = line.trim().split(/\s+/);
    return Number(pgid) === group && !!state && !state.startsWith("Z");
  });
}

export async function confirmProcessGroupExited(group: number) {
  const deadline = performance.now() + SETTLE_MS;
  do {
    try {
      process.kill(-group, 0);
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ESRCH";
    }
    try {
      const alive =
        process.platform === "linux"
          ? await hasLiveLinuxGroup(group)
          : await hasLiveMacGroup(group);
      if (!alive) return true;
    } catch {
      return false;
    }
    await setTimeout(POLL_MS);
  } while (performance.now() < deadline);
  return false;
}
