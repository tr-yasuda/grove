import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
// An unavailable mount must not block the rest of the inventory indefinitely.
const USAGE_TIMEOUT_MS = 30_000;

export async function diskUsageKiB(cwd: string) {
  // GNU and BSD du both support -skx. Don't follow links or cross filesystems.
  const { stdout } = await exec("du", ["-skx", "."], {
    cwd,
    timeout: USAGE_TIMEOUT_MS,
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
  });
  const size = Number(/^(\d+)\s+\.\s*$/.exec(stdout)?.[1]);
  if (!Number.isSafeInteger(size)) throw Error("容量を確認できません。");
  return size;
}
