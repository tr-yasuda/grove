import { createHash } from "node:crypto";
import { gitReadLocal, gitReadLocalRecords, gitReadLocalText } from "./cli.ts";
import { readCommitParents } from "./commitParents.ts";
import { settleTogether } from "./settle.ts";
import {
  compareFixedGitRevisions,
  resolveCommit,
} from "./revisionComparison.ts";
import { revision, validatePath } from "./validation.ts";

const HISTORY_LIMIT = 150;
const HISTORY_FIELDS = 5;
const MAX_SEARCH_RESULT_BYTES = 128 * 1024 * 1024;

function historyArguments(
  range: string | { before: string; after: string; side: "before" | "after" },
  path: string | null,
  maxCount?: number,
) {
  return [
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
    ...(maxCount === undefined ? [] : [`--max-count=${maxCount}`]),
    "--format=%H%x00%aI%x00%an%x00%ae%x00%s",
    "-z",
    ...(typeof range === "string"
      ? [range]
      : [
          range.side === "before" ? "--left-only" : "--right-only",
          range.before + "..." + range.after,
        ]),
    "--",
    ...(path === null ? [] : [path]),
  ];
}

function historyEntry([id, date, author, authorEmail, subject]: string[]) {
  return { id: revision(id), date, author, authorEmail, subject };
}

function isShallow(cwd: string, signal: AbortSignal) {
  return gitReadLocalText(cwd, ["rev-parse", "--is-shallow-repository"], {
    signal,
  });
}

export async function listCommitHistory(
  cwd: string,
  selection: string,
  path: string | null,
  signal: AbortSignal,
) {
  if (path !== null) validatePath(path);
  const tip = await resolveCommit(cwd, selection, signal);
  const [output, shallow] = await settleTogether([
    gitReadLocal(cwd, historyArguments(tip, path, HISTORY_LIMIT + 1), {
      signal,
    }),
    isShallow(cwd, signal),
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
    commits.push(historyEntry(fields.slice(index, index + HISTORY_FIELDS)));
  }
  return {
    tip,
    commits,
    shallow: shallow === "true",
    limited: fields.length > HISTORY_LIMIT * HISTORY_FIELDS,
  };
}

export type CommitHistorySearch = {
  tip: string;
  path: string | null;
  query: string;
  author: string;
  dates?: { from: string; through: string; timeZone: string };
};

export type CommitHistoryCursor = {
  position: number;
  boundary: string;
  prefix: string;
};

type CommitHistorySearchResult = {
  commits: ReturnType<typeof historyEntry>[];
  shallow: boolean;
  next: CommitHistoryCursor | null;
  changed?: true;
};

export async function searchCommitHistory(
  cwd: string,
  criteria: CommitHistorySearch,
  cursor: CommitHistoryCursor | null,
  signal: AbortSignal,
): Promise<CommitHistorySearchResult> {
  const { path, query, author, dates } = criteria;
  if (path !== null) validatePath(path);
  const tip = await resolveCommit(cwd, revision(criteria.tip), signal);
  const words = query.toLowerCase().trim().split(/\s+/);
  const authorTerm = author.toLowerCase().trim();
  const dateFormat =
    dates &&
    new Intl.DateTimeFormat("sv-SE", {
      timeZone: dates.timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  const fromDate = dates?.from
    ? Number(dates.from.replaceAll("-", ""))
    : -Infinity;
  const throughDate = dates?.through
    ? Number(dates.through.replaceAll("-", ""))
    : Infinity;
  const prefix = createHash("sha256").update(
    JSON.stringify([tip, path, query, author]),
  );
  if (dates)
    prefix.update(JSON.stringify([dates.from, dates.through, dates.timeZone]));
  return readCommitHistoryPage(
    cwd,
    historyArguments(tip, path),
    prefix,
    cursor,
    signal,
    {
      matches: (entry) => {
        if (
          authorTerm &&
          !entry.author.toLowerCase().includes(authorTerm) &&
          !entry.authorEmail.toLowerCase().includes(authorTerm)
        )
          return false;
        const searchable = [entry.id, entry.author, entry.subject]
          .join(" ")
          .toLowerCase();
        if (!words.every((word) => searchable.includes(word))) return false;
        if (dateFormat) {
          const authoredAt = Date.parse(entry.date);
          if (Number.isNaN(authoredAt)) return false;
          const authoredOn = Number(
            dateFormat.format(authoredAt).replaceAll("-", ""),
          );
          if (!(fromDate <= authoredOn && authoredOn <= throughDate))
            return false;
        }
        return true;
      },
    },
  );
}

export async function exclusiveCommits(
  cwd: string,
  beforeSelection: string,
  afterSelection: string,
  side: "before" | "after",
  cursor: CommitHistoryCursor | null,
  signal: AbortSignal,
) {
  if (cursor) {
    revision(beforeSelection);
    revision(afterSelection);
  }
  const beforeCommit = resolveCommit(cwd, beforeSelection, signal);
  const [before, after] = await settleTogether([
    beforeCommit,
    beforeSelection === afterSelection
      ? beforeCommit
      : resolveCommit(cwd, afterSelection, signal),
  ]);
  if (cursor && (before !== beforeSelection || after !== afterSelection))
    throw Error("続きの取得には完全なコミット ID を指定してください。");
  const prefix = createHash("sha256").update(
    JSON.stringify(["exclusive-commits", before, after, side]),
  );
  const page = await readCommitHistoryPage(
    cwd,
    historyArguments({ before, after, side }, null),
    prefix,
    cursor,
    signal,
    { ignoreGrafts: true },
  );
  return { before, after, ...page };
}

async function readCommitHistoryPage(
  cwd: string,
  args: string[],
  prefix: ReturnType<typeof createHash>,
  cursor: CommitHistoryCursor | null,
  signal: AbortSignal,
  {
    matches,
    ignoreGrafts,
  }: {
    matches?: (entry: ReturnType<typeof historyEntry>) => boolean;
    ignoreGrafts?: boolean;
  },
): Promise<CommitHistorySearchResult> {
  const commits: ReturnType<typeof historyEntry>[] = [];
  let position = 0;
  let needsBoundary = cursor !== null;
  let acceptedBytes = 0;
  let next: CommitHistoryCursor | null = null;
  const shallow = await isShallow(cwd, signal);
  // A fetch may add a shallow boundary between the check and the history walk.
  await gitReadLocalRecords(
    cwd,
    shallow === "false" ? ["--shallow-file", "", ...args] : args,
    HISTORY_FIELDS,
    (fields, bytes) => {
      const entry = historyEntry(fields);
      position++;
      prefix.update(entry.id + "\0");
      if (cursor && needsBoundary) {
        if (position < cursor.position) return false;
        // Deepening a clone can insert commits before the same boundary.
        if (
          entry.id !== cursor.boundary ||
          prefix.copy().digest("hex") !== cursor.prefix
        )
          return true;
        needsBoundary = false;
      }

      if (matches && !matches(entry)) return false;
      if (commits.length === HISTORY_LIMIT) {
        next = { position, boundary: entry.id, prefix: prefix.digest("hex") };
        return true;
      }
      acceptedBytes += bytes;
      if (acceptedBytes > MAX_SEARCH_RESULT_BYTES)
        throw Error("Git の履歴検索結果が大きすぎます。");
      commits.push(entry);
      return false;
    },
    signal,
    { ignoreGrafts },
  );
  return {
    commits,
    shallow: shallow === "true",
    next,
    ...(needsBoundary ? { changed: true } : {}),
  };
}

export async function commitHistoryChanges(
  cwd: string,
  commit: string,
  signal: AbortSignal,
  lineParent?: string,
) {
  const id = revision(commit);
  const parents = await readCommitParents(cwd, id, signal);
  if (lineParent !== undefined && !parents.includes(revision(lineParent)))
    throw Error("行の変更前の親コミットが一致しません。");
  const parent = lineParent ?? parents[0];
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
    parentCount: parents.length,
  };
}
