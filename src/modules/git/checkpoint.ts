import { copyFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { git, gitReadLocalText, gitText } from "./cli.ts";
import { pathFields } from "./pathFields.ts";
import {
  clearIndexReadHints,
  privateCheckoutIndexConfig,
  withPrivateCheckoutIndex,
} from "./privateIndex.ts";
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
    const headBefore = await gitReadLocalText(cwd, [
      "rev-parse",
      "--verify",
      "HEAD",
    ]);
    // If metadata fails, the checkpoint may still be writing its private ref.
    // Keep both operations under the same lease until they settle.
    const [metadata, checkpointResult] = await Promise.allSettled([
      checkoutRefs(cwd),
      checkpoint(cwd, "inspect"),
    ]);
    if (metadata.status === "rejected") throw metadata.reason;
    if (checkpointResult.status === "rejected") throw checkpointResult.reason;
    const headAfter = await gitReadLocalText(cwd, [
      "rev-parse",
      "--verify",
      "HEAD",
    ]);
    const originHead =
      headBefore === headAfter && headAfter === metadata.value.head
        ? metadata.value.head
        : undefined;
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
      ...(originHead && { originHead }),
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
        ...privateCheckoutIndexConfig,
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

async function checkpoint(cwd: string, purpose: "inspect" | "turn") {
  return withPrivateCheckoutIndex(cwd, async (index) => {
    const hasStagedChanges =
      purpose === "inspect" && (await indexDiffersFrom(cwd, index, "HEAD"));
    const stagedIndex = join(dirname(index), "staged-index");
    if (hasStagedChanges) await copyFile(index, stagedIndex);
    await clearIndexReadHints(cwd, index);
    // 複数のターンで同時にインデックスを並列読み込みすると、検索と競合する。
    const indexOptions =
      purpose === "turn" ? ["-c", "core.preloadIndex=false"] : [];
    await git(
      cwd,
      [...privateCheckoutIndexConfig, ...indexOptions, "add", "-A", "--", "."],
      index,
    );
    const tree = revision(
      await gitText(cwd, [...privateCheckoutIndexConfig, "write-tree"], index),
    );
    const stagedChangesDiffer =
      hasStagedChanges && (await indexDiffersFrom(cwd, stagedIndex, tree));
    await git(
      cwd,
      [
        ...privateCheckoutIndexConfig,
        "update-ref",
        `refs/ade/checkpoints/${tree}`,
        tree,
      ],
      index,
    );
    return { tree, stagedChangesDiffer };
  });
}
