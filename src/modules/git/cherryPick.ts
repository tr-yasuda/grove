import { basename } from "node:path";
import { git, gitReadLocal, gitReadLocalText, nulFields } from "./cli.ts";
import { readCommitParents } from "./commitParents.ts";
import { withWorktreeLock } from "./serialize.ts";
import { revision } from "./validation.ts";
import { assertOwner } from "./worktrees.ts";

export async function commitParent(
  cwd: string,
  commit: string,
  signal?: AbortSignal,
) {
  const id = revision(commit);
  const parents = await readCommitParents(cwd, id, signal);
  const [parent] = parents;
  // The sequencer must use the same parent as the approved diff, including with shallow history and grafts.
  if (
    parents.length !== 1 ||
    (await gitReadLocalText(
      cwd,
      ["rev-list", "--max-count=1", "--parents", id, "--"],
      { signal },
    )) !==
      id + " " + parent
  )
    throw Error("親が1つあるコミットを指定してください。");
  return parent;
}

export async function replacementRefsPresent(
  cwd: string,
  signal?: AbortSignal,
) {
  return Boolean(
    await gitReadLocalText(
      cwd,
      ["for-each-ref", "--count=1", "--format=%(refname)", "refs/replace/"],
      { signal },
    ),
  );
}

export type CommitImport = { base: string; commit: string; parent: string };

export async function applyCommitToNewWorktree(
  cwd: string,
  repo: string,
  worktreeId: string,
  selection: CommitImport,
): Promise<"applied" | "conflict" | "stopped"> {
  return withWorktreeLock(cwd, async () => {
    await assertOwner(cwd, repo, worktreeId, "require-record");
    const { base, commit, parent } = selection;
    try {
      if (
        (await replacementRefsPresent(cwd)) ||
        (await commitParent(cwd, commit)) !== parent
      )
        return "stopped";
      const status = nulFields(
        await gitReadLocal(cwd, [
          "status",
          "--porcelain=v2",
          "-z",
          "--branch",
          "--untracked-files=all",
          "--ignored=matching",
          "--ignore-submodules=none",
        ]),
      );
      if (
        status.some((field) => !field.startsWith("# ")) ||
        !status.includes("# branch.oid " + base) ||
        !status.includes("# branch.head ade/" + basename(cwd))
      )
        return "stopped";
    } catch {
      return "stopped";
    }
    try {
      await git(
        cwd,
        ["--no-replace-objects", "cherry-pick", "-x", "--", revision(commit)],
        undefined,
        undefined,
        undefined,
        true,
      );
      return "applied";
    } catch {
      const unmerged = await gitReadLocal(cwd, [
        "ls-files",
        "--unmerged",
        "-z",
      ]).catch(() => undefined);
      return unmerged?.length ? "conflict" : "stopped";
    }
  });
}
