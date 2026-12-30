import { copyFile, lstat, mkdtemp, rm, utimes } from "node:fs/promises";
import { dirname, join } from "node:path";
import { gitReadLocalText } from "./cli.ts";

export const gitCheckoutPath = (
  cwd: string,
  name: string,
  signal?: AbortSignal,
) =>
  gitReadLocalText(
    cwd,
    ["rev-parse", "--path-format=absolute", "--git-path", name],
    {
      signal,
    },
  );

export async function stagedIndexVersion(cwd: string, signal?: AbortSignal) {
  const path = await gitCheckoutPath(cwd, "index", signal);
  const entry = await lstat(path, { bigint: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    },
  );
  if (!entry?.isFile() || entry.nlink !== 1n) return undefined;
  return {
    path,
    identity: `${entry.dev}:${entry.ino}:${entry.size}:${entry.mtimeNs}:${entry.ctimeNs}`,
  };
}

export async function withStagedCommitIndexCopy<T>(
  cwd: string,
  operation: (index: {
    directory: string;
    original: string;
    saved: string;
  }) => Promise<T>,
) {
  const original = await gitCheckoutPath(cwd, "index");
  // The launcher links its lock witness into place on the same filesystem.
  const directory = await mkdtemp(
    join(dirname(original), "grove-staged-commit-"),
  );
  try {
    const entry = await lstat(original);
    if (!entry.isFile() || entry.nlink !== 1)
      throw Error("Git インデックスを確認できません。");
    const saved = join(directory, "original-index");
    await copyFile(original, saved);
    await utimes(saved, entry.mtime, entry.mtime);
    return await operation({ directory, original, saved });
  } finally {
    if (!(await ownsStagedCommitLock(original, directory)))
      await rm(directory, { recursive: true, force: true });
  }
}

export async function copyStagedCommitIndex(
  source: string,
  destination: string,
) {
  const { mtime } = await lstat(source);
  await copyFile(source, destination);
  // Preserve the index's timestamp for Git's racy-clean check.
  await utimes(destination, mtime, mtime);
}

export async function ownsStagedCommitLock(
  original: string,
  directory: string,
) {
  try {
    const [lock, witness] = await Promise.all([
      lstat(original + ".lock"),
      lstat(join(directory, "index-lock")),
    ]);
    return (
      lock.isFile() &&
      witness.isFile() &&
      lock.dev === witness.dev &&
      lock.ino === witness.ino
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
