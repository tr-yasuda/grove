import { gitReadLocal, gitReadLocalText } from "./cli.ts";
import { changes, content } from "./diff.ts";
import { settleTogether } from "./settle.ts";
import { revision, validatePath } from "./validation.ts";

function stashLog(cwd: string, format: string, signal?: AbortSignal) {
  return gitReadLocal(
    cwd,
    [
      "stash",
      "list",
      "--no-color",
      "--no-decorate",
      "--no-show-signature",
      "--no-notes",
      "--encoding=UTF-8",
      "-z",
      `--format=${format}`,
    ],
    { signal },
  );
}

export async function listStashes(cwd: string) {
  const output = await stashLog(cwd, "%H%x00%gd%x00%gs%x00%cI");
  const fields = output.toString("utf8").split("\0");
  if (fields.pop() !== "" || fields.length % 4 !== 0)
    throw Error("Git stash 一覧を読み取れません。");

  const entries = [];
  for (let index = 0; index < fields.length; index += 4) {
    const [oid, selector, subject, createdAt] = fields.slice(index, index + 4);
    if (!/^stash@\{\d+\}$/.test(selector))
      throw Error("Git stash の番号を読み取れません。");
    entries.push({ oid: revision(oid), selector, subject, createdAt });
  }
  return entries;
}

export type StashGroup = "staged" | "unstaged" | "untracked";

async function isListed(cwd: string, oid: string, signal: AbortSignal) {
  const entries = await stashLog(cwd, "%H", signal);
  return entries.toString("ascii").split("\0").includes(oid);
}

export async function inspectStash(
  cwd: string,
  oid: string,
  signal: AbortSignal,
) {
  revision(oid);
  if (!(await isListed(cwd, oid, signal))) return null;
  const commit = await gitReadLocal(cwd, ["cat-file", "commit", oid], {
    signal,
  });
  const headerEnd = commit.indexOf("\n\n");
  if (headerEnd < 0) throw Error("Git stash のコミットヘッダーが無効です。");
  const parents = commit
    .subarray(0, headerEnd)
    .toString("utf8")
    .split("\n")
    .filter((header) => header.startsWith("parent "))
    .map((header) => revision(header.slice("parent ".length)));
  if (parents.length !== 2 && parents.length !== 3)
    throw Error("Git stash の親コミットが無効です。");

  const [head, index, untrackedCommit] = parents;
  const ranges = {
    staged: { base: head, target: index },
    unstaged: { base: index, target: oid },
    untracked: untrackedCommit
      ? {
          base: await gitReadLocalText(
            cwd,
            ["hash-object", "-t", "tree", "--stdin"],
            { input: "", signal },
          ),
          target: untrackedCommit,
        }
      : undefined,
  };
  const [staged, unstaged, untracked] = await settleTogether([
    changes(cwd, head, index, false, "stash", signal),
    changes(cwd, index, oid, false, "stash", signal),
    ranges.untracked
      ? changes(
          cwd,
          ranges.untracked.base,
          ranges.untracked.target,
          false,
          "stash",
          signal,
        )
      : Promise.resolve([]),
  ]);
  return { oid, ranges, changes: { staged, unstaged, untracked } };
}

export async function readStashFile(
  cwd: string,
  inspection: NonNullable<Awaited<ReturnType<typeof inspectStash>>>,
  group: StashGroup,
  path: string,
  signal: AbortSignal,
) {
  validatePath(path);
  if (!(await isListed(cwd, inspection.oid, signal))) return null;
  const change = inspection.changes[group].find((entry) => entry.path === path);
  const range = inspection.ranges[group];
  if (!range || !change)
    throw Error("選んだファイルはこの Git stash の差分にありません。");

  const [before, after] = await settleTogether([
    change.status === "A"
      ? Promise.resolve("")
      : content(cwd, range.base, change.oldPath, { signal }),
    change.status === "D"
      ? Promise.resolve("")
      : content(cwd, range.target, change.path, { signal }),
  ]);
  return { before, after };
}
