import { createHash } from "node:crypto";
import { gitReadLocal, gitReadLocalRecords, gitReadLocalText } from "./cli.ts";
import { readCommitParents } from "./commitParents.ts";
import { rawDiffEntries } from "./rawDiff.ts";
import { settleTogether } from "./settle.ts";
import {
  compareFixedGitRevisions,
  resolveCommit,
} from "./revisionComparison.ts";
import { revision, validatePath } from "./validation.ts";

const HISTORY_LIMIT = 150;
const HISTORY_FIELDS = 5;
const MAX_SEARCH_RESULT_BYTES = 128 * 1024 * 1024;
const HISTORY_LOG_OUTPUT_ARGUMENTS = [
  "--no-use-mailmap",
  "--no-notes",
  "--no-show-signature",
  "--no-decorate",
  "--no-color",
  "--no-patch",
];
const LOCAL_DIFF_ARGUMENTS = [
  "--ignore-submodules=none",
  "--no-ext-diff",
  "--no-textconv",
];

function historyArguments(
  range: string | { before: string; after: string; side: "before" | "after" },
  path: string | null,
  {
    maxCount,
    code,
    excludedBoundaries = [],
  }: {
    maxCount?: number;
    code?: CommitHistorySearch["code"];
    excludedBoundaries?: string[];
  } = {},
) {
  return [
    "log",
    "--date-order",
    "--full-history",
    "--root",
    "--no-follow",
    ...HISTORY_LOG_OUTPUT_ARGUMENTS,
    ...(code
      ? ["--diff-merges=first-parent", ...codeDiffArguments(code)]
      : ["--no-renames"]),
    ...LOCAL_DIFF_ARGUMENTS,
    "--encoding=UTF-8",
    ...(maxCount === undefined ? [] : [`--max-count=${maxCount}`]),
    `--format=%H%x00%aI%x00%an%x00%ae%x00%s${code ? "%x00%P" : ""}`,
    "-z",
    ...(typeof range === "string"
      ? [range]
      : [
          range.side === "before" ? "--left-only" : "--right-only",
          range.before + "..." + range.after,
        ]),
    ...excludedBoundaries.map((id) => "^" + id),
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

async function shallowBoundaries(
  cwd: string,
  tip: string,
  signal: AbortSignal,
) {
  // Pickaxe must skip shallow boundaries before trying to read their root diff.
  const boundaries: string[] = [];
  await gitReadLocalRecords(
    cwd,
    [
      "log",
      ...HISTORY_LOG_OUTPUT_ARGUMENTS,
      "--max-parents=0",
      "--format=%H",
      "-z",
      tip,
      "--",
    ],
    1,
    async ([id]) => {
      if ((await readCommitParents(cwd, id, signal)).length)
        boundaries.push(id);
      return false;
    },
    signal,
    { ignoreGrafts: true },
  );
  return boundaries;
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
    gitReadLocal(
      cwd,
      historyArguments(tip, path, { maxCount: HISTORY_LIMIT + 1 }),
      {
        signal,
      },
    ),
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
  code?: { text: string; mode: "lines" | "count" };
};

function codeDiffArguments({
  text,
  mode,
}: NonNullable<CommitHistorySearch["code"]>) {
  // Closing brackets and braces are literal outside POSIX ERE constructs.
  const pickaxe =
    mode === "count"
      ? "-S" + text
      : "-G" + text.replace(/[.^$*+?()[{|\\]/g, "\\$&");
  return ["-M", "-O/dev/null", pickaxe];
}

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
  const { path, query, author, dates, code } = criteria;
  if (path !== null) {
    if (code) throw Error("コードの検索はパスを絞らない履歴で使えます。");
    validatePath(path);
  }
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
  if (code) prefix.update(JSON.stringify([code.mode, code.text]));
  return readCommitHistoryPage(cwd, tip, prefix, cursor, signal, {
    path,
    code,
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
  });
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
    { before, after, side },
    prefix,
    cursor,
    signal,
    { ignoreGrafts: true },
  );
  return { before, after, ...page };
}

async function readCommitHistoryPage(
  cwd: string,
  range: Parameters<typeof historyArguments>[0],
  prefix: ReturnType<typeof createHash>,
  cursor: CommitHistoryCursor | null,
  signal: AbortSignal,
  {
    matches,
    path = null,
    code,
    ignoreGrafts = code !== undefined,
  }: {
    path?: string | null;
    code?: CommitHistorySearch["code"];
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
  const excludedBoundaries =
    code && typeof range === "string" && shallow === "true"
      ? await shallowBoundaries(cwd, range, signal)
      : [];
  const args = historyArguments(range, path, { code, excludedBoundaries });
  const consume = (fields: string[], bytes: number) => {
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
  };
  // A fetch may add a shallow boundary between the check and the history walk.
  await gitReadLocalRecords(
    cwd,
    shallow === "false" ? ["--shallow-file", "", ...args] : args,
    code ? HISTORY_FIELDS + 1 : HISTORY_FIELDS,
    (fields, bytes) => {
      if (!code || fields[HISTORY_FIELDS] !== "") return consume(fields, bytes);
      return readCommitParents(cwd, fields[0], signal).then(
        (parents) => parents.length === 0 && consume(fields, bytes),
      );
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
  choice?: CommitHistorySearch["code"] | { lineParent: string },
) {
  const lineParent =
    choice && "lineParent" in choice ? choice.lineParent : undefined;
  const code = choice && "mode" in choice ? choice : undefined;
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
  const [comparison, matches] = await settleTogether([
    compareFixedGitRevisions(cwd, before, id, {
      signal,
      source: "commit-history",
    }),
    code
      ? readMatchingCodeFiles(cwd, before, id, code, signal)
      : Promise.resolve(undefined),
  ]);
  return {
    kind: "comparison" as const,
    ...comparison,
    root: !parent,
    parentCount: parents.length,
    ...matches,
  };
}

async function readMatchingCodeFiles(
  cwd: string,
  before: string,
  after: string,
  code: NonNullable<CommitHistorySearch["code"]>,
  signal: AbortSignal,
) {
  const diff = await gitReadLocal(
    cwd,
    [
      "diff",
      "--raw",
      "-z",
      ...LOCAL_DIFF_ARGUMENTS,
      ...codeDiffArguments(code),
      before,
      after,
      "--",
    ],
    { signal },
  ).catch(() => {
    signal.throwIfAborted();
    // The process error contains the command line, including the search text.
    return undefined;
  });
  if (!diff) return undefined;
  const matchingPaths: string[] = [];
  const matchingUnsupportedLabels: string[] = [];
  for (const { file } of rawDiffEntries(diff)) {
    if (file.unsupportedLabel)
      matchingUnsupportedLabels.push(file.unsupportedLabel);
    else matchingPaths.push(file.path);
  }
  return {
    matchingPaths,
    ...(matchingUnsupportedLabels.length && { matchingUnsupportedLabels }),
  };
}
