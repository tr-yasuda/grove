import { copyFile, mkdtemp, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { git, gitText, nulFields } from "./cli.ts";
import { revision } from "./validation.ts";
import { assertOwner, checkoutRefs, root } from "./worktrees.ts";
import { withWorktreeLock } from "./serialize.ts";

export async function snapshot(cwd: string, repository?: string) {
  return withWorktreeLock(cwd, async () => {
    // A session checkout can be replaced while a previous save is running.
    if (repository !== undefined) await assertOwner(cwd, repository);
    else if ((await root(cwd)) !== resolve(cwd))
      throw new Error("作業ツリーのルートが移動しました。");
    return checkpoint(cwd);
  });
}

export async function inspectCheckout(cwd: string, repository: string) {
  return withWorktreeLock(cwd, async () => {
    await assertOwner(cwd, repository);
    // If metadata fails, the checkpoint may still be writing its private ref.
    // Keep both operations under the same lease until they settle.
    const [metadata, checkpointResult] = await Promise.allSettled([
      checkoutRefs(cwd),
      checkpoint(cwd),
    ]);
    if (metadata.status === "rejected") throw metadata.reason;
    if (checkpointResult.status === "rejected") throw checkpointResult.reason;
    // The file list and review must describe one tree. Avoid racing a second
    // filesystem scan against git add or including paths absent from this revision.
    const rev = checkpointResult.value;
    const files = nulFields(
      await git(cwd, ["ls-tree", "-r", "--name-only", "-z", rev]),
    );
    return { ...metadata.value, rev, files };
  });
}

async function checkpoint(cwd: string) {
  const temp = await mkdtemp(join(tmpdir(), "ade-index-"));
  const index = join(temp, "index");
  try {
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
    // Keep background snapshots from fanning out into a pool of stat threads
    // while the foreground renderer handles keyboard input.
    await git(
      cwd,
      ["-c", "core.preloadIndex=false", "add", "-A", "--", "."],
      index,
    );
    const tree = revision(await gitText(cwd, ["write-tree"], index));
    await git(cwd, ["update-ref", `refs/ade/checkpoints/${tree}`, tree], index);
    return tree;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
