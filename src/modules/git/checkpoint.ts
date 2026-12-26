import { copyFile, mkdtemp, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { git, gitText } from "./cli.ts";
import { pathFields } from "./pathFields.ts";
import { revision } from "./validation.ts";
import { assertOwner, checkoutRefs, root } from "./worktrees.ts";
import { withWorktreeLock } from "./serialize.ts";

export async function snapshot(cwd: string, repository?: string) {
  return withSnapshot(cwd, repository, async (tree) => tree);
}

// Keep editor saves queued until the caller has used this exact tree.
export async function withSnapshot<T>(
  cwd: string,
  repository: string | undefined,
  use: (tree: string) => Promise<T>,
  beforeSnapshot?: () => Promise<void>,
) {
  return withWorktreeLock(cwd, async () => {
    // A session checkout can be replaced while a previous save is running.
    if (repository !== undefined) await assertOwner(cwd, repository);
    else if ((await root(cwd)) !== resolve(cwd))
      throw new Error("作業ツリーのルートが移動しました。");
    await beforeSnapshot?.();
    return use((await checkpoint(cwd, "turn")).tree);
  });
}

export async function inspectCheckout(cwd: string, repository: string) {
  return withWorktreeLock(cwd, async () => {
    await assertOwner(cwd, repository);
    // If metadata fails, the checkpoint may still be writing its private ref.
    // Keep both operations under the same lease until they settle.
    const [metadata, checkpointResult] = await Promise.allSettled([
      checkoutRefs(cwd),
      checkpoint(cwd, "inspect"),
    ]);
    if (metadata.status === "rejected") throw metadata.reason;
    if (checkpointResult.status === "rejected") throw checkpointResult.reason;
    // The file list and review must describe one tree. Avoid racing a second
    // filesystem scan against git add or including paths absent from this revision.
    const { tree: rev, stagedChangesDiffer } = checkpointResult.value;
    const fields = pathFields(
      await git(cwd, ["ls-tree", "-r", "--name-only", "-z", rev]),
    );
    const files: string[] = [];
    const unsupportedPaths: string[] = [];
    for (const entry of fields) {
      if (typeof entry === "string") files.push(entry);
      else unsupportedPaths.push(entry.escaped);
    }
    return {
      ...metadata.value,
      rev,
      files,
      stagedChangesDiffer,
      ...(unsupportedPaths.length && { unsupportedPaths }),
    };
  });
}

async function indexDiffersFrom(cwd: string, index: string, tree: string) {
  try {
    await git(
      cwd,
      [
        "diff-index",
        "--cached",
        "--quiet",
        "--ignore-submodules=none",
        "--ita-invisible-in-index",
        tree,
        "--",
      ],
      index,
    );
    return false;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === 1)
      return true;
    throw error;
  }
}

async function copyCheckoutIndex(cwd: string, index: string) {
  // Keep the user's staging area intact. Copying also preserves staged ignored files.
  const current = await gitText(cwd, [
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  ]);
  try {
    // Git rechecks files whose timestamps overlap the index write. A
    // fresh mtime on the private copy can hide same-size edits.
    const { mtime } = await stat(current);
    await copyFile(current, index);
    await utimes(index, mtime, mtime);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    await git(cwd, ["read-tree", "HEAD"], index);
  }
}

async function clearAssumeUnchanged(cwd: string, index: string) {
  // assume-unchanged が残ると git add が編集や削除を見落とす。疎なチェックアウトの欠落は削除扱いにしない。
  const entries = await git(cwd, ["ls-files", "-v", "-z"], index);
  // Git のパスは UTF-8 とは限らない。末尾の NUL ごと update-index に渡す。
  const paths: Buffer[] = [];
  for (let start = 0; start < entries.length;) {
    const end = entries.indexOf(0, start);
    if (end < 0) throw Error("git ls-files の出力が途中で途切れました。");
    if (entries[start] === "h".charCodeAt(0))
      paths.push(entries.subarray(start + 2, end + 1));
    start = end + 1;
  }
  if (paths.length)
    await git(
      cwd,
      ["update-index", "--no-assume-unchanged", "-z", "--stdin"],
      index,
      Buffer.concat(paths),
    );
}

async function checkpoint(cwd: string, purpose: "inspect" | "turn") {
  const temp = await mkdtemp(join(tmpdir(), "ade-index-"));
  const index = join(temp, "index");
  try {
    await copyCheckoutIndex(cwd, index);
    const hasStagedChanges =
      purpose === "inspect" && (await indexDiffersFrom(cwd, index, "HEAD"));
    const stagedIndex = join(temp, "staged-index");
    if (hasStagedChanges) await copyFile(index, stagedIndex);
    await clearAssumeUnchanged(cwd, index);
    // 複数のターンで同時にインデックスを並列読み込みすると、検索と競合する。
    const indexOptions =
      purpose === "turn" ? ["-c", "core.preloadIndex=false"] : [];
    await git(cwd, [...indexOptions, "add", "-A", "--", "."], index);
    const tree = revision(await gitText(cwd, ["write-tree"], index));
    const stagedChangesDiffer =
      hasStagedChanges && (await indexDiffersFrom(cwd, stagedIndex, tree));
    await git(cwd, ["update-ref", `refs/ade/checkpoints/${tree}`, tree], index);
    return { tree, stagedChangesDiffer };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
