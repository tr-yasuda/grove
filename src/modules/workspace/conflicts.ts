import type { Session } from "../../store.ts";
import { git, gitText, nulFields } from "../git/cli.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { settleTogether } from "../git/settle.ts";
import { revision } from "../git/validation.ts";
import { assertOwner } from "../git/worktrees.ts";

// Keep a single comparison bounded in IPC and the dialog. Always report totals.
const MAX_DISPLAY_PATHS = 100;
function paths(values: string[]) {
  return { count: values.length, paths: values.slice(0, MAX_DISPLAY_PATHS) };
}
function owner({ id, cwd, repo }: Session) {
  return assertOwner(cwd, repo, id.slice(0, 8));
}
async function head(session: Session) {
  await owner(session);
  return revision(
    await gitText(session.cwd, ["rev-parse", "--verify", "HEAD"]),
  );
}

async function changed(session: Session, base: string, expectedHead: string) {
  return withWorktreeLock(session.cwd, async () => {
    if ((await head(session)) !== expectedHead)
      throw Error("HEAD が変わりました。再比較してください。");
    const diff = (...args: string[]) =>
      git(session.cwd, [
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--name-only",
        "-z",
        ...args,
        "--",
      ]).then(nulFields);
    // Include both ends of renames and staged changes undone only in the worktree.
    const committed = await diff(base, expectedHead);
    const staged = await diff("--cached", expectedHead);
    const unstaged = await diff();
    const untracked = nulFields(
      await git(session.cwd, [
        "ls-files",
        "--others",
        "--exclude-standard",
        "-z",
      ]),
    );
    return new Set([...committed, ...staged, ...unstaged, ...untracked]);
  });
}

// git merge-tree --write-tree uses exit code 1 for conflicts. Even a directory
// conflict without any unmerged index entries must never be reported as clean.
async function mergePreview(cwd: string, left: string, right: string) {
  try {
    const output = await git(cwd, [
      "merge-tree",
      "--write-tree",
      "--name-only",
      "-z",
      "--no-messages",
      left,
      right,
    ]);
    const [tree] = nulFields(output);
    revision(tree);
    return { status: "clean" as const, ...paths([]) };
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === 1 &&
      "stdout" in error &&
      Buffer.isBuffer(error.stdout)
    ) {
      const [tree, ...conflicts] = nulFields(error.stdout);
      revision(tree);
      return { status: "conflict" as const, ...paths(conflicts) };
    }
    // Old Git versions and failed merge drivers do not establish a clean merge.
    return { status: "unknown" as const, ...paths([]) };
  }
}

export async function compareWorktrees(left: Session, right: Session) {
  if (
    left.repo !== right.repo ||
    left.id === right.id ||
    left.cwd === right.cwd
  )
    throw Error("同一リポジトリの異なる作業ツリーを選択してください。");
  const [first, second] = await settleTogether([head(left), head(right)]);
  const base = revision(await gitText(left.cwd, ["merge-base", first, second]));
  const [a, b] = await settleTogether([
    changed(left, base, first),
    changed(right, base, second),
  ]);
  const overlap = paths([...a].filter((path) => b.has(path)));
  const merge = await mergePreview(left.cwd, first, second);
  const [currentFirst, currentSecond] = await settleTogether([
    head(left),
    head(right),
  ]);
  if (currentFirst !== first || currentSecond !== second)
    throw Error("比較中に HEAD が変わりました。再比較してください。");
  return { first, second, base, merge, overlap };
}

export type WorktreeComparison = Awaited<ReturnType<typeof compareWorktrees>>;
