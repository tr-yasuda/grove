import { randomUUID } from "node:crypto";
import { lstat, mkdir, realpath, rmdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileBirthIdentity } from "../git/files.ts";
import type {
  RecordedReplacement,
  ReplacementAction,
} from "./replacementJournal.ts";

// Keep interrupted writes outside the checkout so Git never sees their contents.
function location(cwd: string, key: string) {
  return join(dirname(cwd), `.grove-replace-${key}`);
}

export function stagedFilename(restoreKey: string, action: ReplacementAction) {
  return `${restoreKey}-${action}`;
}

async function statIfPresent(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}

export async function createReplacementStaging(cwd: string) {
  const name = randomUUID();
  const directory = location(cwd, name);
  await mkdir(directory, { mode: 0o700 });
  const stat = await lstat(directory);
  if (!stat.isDirectory() || (await realpath(directory)) !== directory)
    throw Error("置換の一時ディレクトリーを確認できません。");
  return { directory, name, identity: fileBirthIdentity(stat) };
}

export async function clearReplacementStaging(
  cwd: string,
  batch: RecordedReplacement,
) {
  if (!batch.staging || !batch.staging_name) return;
  const directory = location(cwd, batch.staging_name);
  const stat = await statIfPresent(directory);
  if (
    !stat?.isDirectory() ||
    fileBirthIdentity(stat) !== batch.staging ||
    (await realpath(directory)) !== directory
  )
    return;
  for (const file of batch.files) {
    for (const action of ["applied", "restored"] as const) {
      const identity = file[`${action}_created`];
      if (!identity) continue;
      const path = join(directory, stagedFilename(file.restore_key, action));
      const temporary = await statIfPresent(path);
      if (
        temporary?.isFile() &&
        temporary.nlink === 1 &&
        fileBirthIdentity(temporary) === identity
      )
        await unlink(path);
    }
  }
  await rmdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOTEMPTY" && error.code !== "ENOENT") throw error;
  });
}
