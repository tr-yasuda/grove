import { gitReadLocal, gitReadLocalText } from "./cli.ts";
import { settleTogether } from "./settle.ts";
import {
  compareFixedGitRevisions,
  resolveCommit,
} from "./revisionComparison.ts";
import { revision, validatePath } from "./validation.ts";

const HISTORY_LIMIT = 150;
const HISTORY_FIELDS = 4;

export async function listCommitHistory(
  cwd: string,
  selection: string,
  path: string | null,
  signal: AbortSignal,
) {
  if (path !== null) validatePath(path);
  const tip = await resolveCommit(cwd, selection, signal);
  const [output, shallow] = await settleTogether([
    gitReadLocal(
      cwd,
      [
        "log",
        "--date-order",
        "--full-history",
        "--root",
        "--no-follow",
        "--no-use-mailmap",
        "--no-notes",
        "--no-show-signature",
        "--no-decorate",
        "--no-color",
        "--no-patch",
        "--no-renames",
        "--ignore-submodules=none",
        "--no-ext-diff",
        "--no-textconv",
        "--encoding=UTF-8",
        `--max-count=${HISTORY_LIMIT + 1}`,
        "--format=%H%x00%aI%x00%an%x00%s",
        "-z",
        tip,
        "--",
        ...(path === null ? [] : [path]),
      ],
      { signal },
    ),
    gitReadLocalText(cwd, ["rev-parse", "--is-shallow-repository"], { signal }),
  ]);
  const fields = output.toString("utf8").split("\0");
  if (fields.pop() !== "" || fields.length % HISTORY_FIELDS !== 0)
    throw Error("Git の履歴を読み取れません。");
  const commits = [];
  for (
    let index = 0;
    index < Math.min(fields.length, HISTORY_LIMIT * HISTORY_FIELDS);
    index += HISTORY_FIELDS
  ) {
    const [id, date, author, subject] = fields.slice(
      index,
      index + HISTORY_FIELDS,
    );
    commits.push({ id: revision(id), date, author, subject });
  }
  return {
    tip,
    commits,
    shallow: shallow === "true",
    limited: fields.length > HISTORY_LIMIT * HISTORY_FIELDS,
  };
}

export async function commitHistoryChanges(
  cwd: string,
  commit: string,
  signal: AbortSignal,
) {
  const id = revision(commit);
  const object = await gitReadLocal(cwd, ["cat-file", "commit", id], {
    signal,
  });
  // Log traversal treats shallow boundaries as roots, even when the raw object records parents.
  const headerEnd = object.indexOf("\n\n");
  if (headerEnd < 0) throw Error("Git のコミットヘッダーが無効です。");
  const parentHeader = object
    .toString("latin1", 0, headerEnd)
    .split("\n")
    .find((header) => header.startsWith("parent "));
  const parent = parentHeader && revision(parentHeader.slice("parent ".length));
  if (parent) {
    const type = await gitReadLocalText(cwd, ["cat-file", "-t", parent], {
      signal,
    }).catch(() => {
      signal.throwIfAborted();
    });
    if (type !== "commit") return { kind: "missing-parent" as const, parent };
  }
  const before =
    parent ??
    revision(
      await gitReadLocalText(cwd, ["hash-object", "-t", "tree", "--stdin"], {
        input: "",
        signal,
      }),
    );
  return {
    kind: "comparison" as const,
    ...(await compareFixedGitRevisions(cwd, before, id, {
      signal,
      source: "commit-history",
    })),
    root: !parent,
  };
}
