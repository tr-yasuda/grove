import { copyFile, mkdtemp, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, gitText } from "./cli.ts";

// GIT_INDEX_FILE redirects index writes, but Git writes and expires
// sharedindex files in the checkout's actual Git directory.
export const privateCheckoutIndexConfig = [
  "-c",
  "core.splitIndex=false",
  "-c",
  "splitIndex.sharedIndexExpire=never",
] as const;

export async function withPrivateCheckoutIndex<T>(
  cwd: string,
  operation: (index: string) => Promise<T>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const directory = await mkdtemp(join(tmpdir(), "ade-index-"));
  const index = join(directory, "index");
  try {
    await copyCheckoutIndex(cwd, index, signal);
    signal?.throwIfAborted();
    return await operation(index);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function copyCheckoutIndex(
  cwd: string,
  index: string,
  signal?: AbortSignal,
) {
  // Keep the user's staging area intact. Copying also preserves staged ignored files.
  const current = await gitText(
    cwd,
    ["rev-parse", "--path-format=absolute", "--git-path", "index"],
    undefined,
    signal,
  );
  try {
    // Git rechecks files whose timestamps overlap the index write. A
    // fresh mtime on the private copy can hide same-size edits.
    const { mtime } = await stat(current);
    await copyFile(current, index);
    await utimes(index, mtime, mtime);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    await git(
      cwd,
      [...privateCheckoutIndexConfig, "read-tree", "HEAD"],
      index,
      undefined,
      signal,
    );
  }
}

export async function clearIndexReadHints(
  cwd: string,
  index: string,
  {
    checkSkippedFiles = false,
    signal,
  }: { checkSkippedFiles?: boolean; signal?: AbortSignal } = {},
) {
  // assume-unchanged が残ると差分とチェックポイントが編集や削除を見落とす。
  const entries = await git(
    cwd,
    [...privateCheckoutIndexConfig, "ls-files", "-v", "-z"],
    index,
    undefined,
    signal,
  );
  // Git のパスは UTF-8 とは限らない。末尾の NUL ごと update-index に渡す。
  const assumedUnchanged: Buffer[] = [];
  const skippedFiles: Buffer[] = [];
  for (let start = 0; start < entries.length;) {
    signal?.throwIfAborted();
    const end = entries.indexOf(0, start);
    if (end < 0) throw Error("git ls-files の出力が途中で途切れました。");
    const flag = entries.toString("ascii", start, start + 1);
    if (flag === "h" || (checkSkippedFiles && flag === "s"))
      assumedUnchanged.push(entries.subarray(start + 2, end + 1));
    if (checkSkippedFiles && (flag === "S" || flag === "s"))
      skippedFiles.push(entries.subarray(start + 2, end + 1));
    start = end + 1;
  }
  if (skippedFiles.length)
    await git(
      cwd,
      [
        ...privateCheckoutIndexConfig,
        "update-index",
        "--no-skip-worktree",
        "-z",
        "--stdin",
      ],
      index,
      Buffer.concat(skippedFiles),
      signal,
    );
  if (assumedUnchanged.length)
    await git(
      cwd,
      [
        ...privateCheckoutIndexConfig,
        "update-index",
        "--no-assume-unchanged",
        "-z",
        "--stdin",
      ],
      index,
      Buffer.concat(assumedUnchanged),
      signal,
    );
}
