import { blamePath } from "./blamePath.ts";
import { gitReadLocal, gitReadLocalText } from "./cli.ts";
import { readCommitParents } from "./commitParents.ts";
import { revision, validatePath } from "./validation.ts";

type OriginPath = { path: string; unsupportedPath?: true };
function originPath(filename: string): OriginPath {
  try {
    return { path: blamePath(filename) };
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return { path: filename, unsupportedPath: true };
  }
}

type CommitLineAuthor = OriginPath & {
  kind: "commit";
  commit: string;
  line: number;
  author: string;
  subject: string;
  authoredAt: number | undefined;
  previous?: OriginPath & { commit: string };
};

export type LineAuthor = CommitLineAuthor | { kind: "shallow" };

export const AUTHOR_PAGE_LINES = 100;

export async function lineAuthors(
  cwd: string,
  tip: string,
  path: string,
  first: number,
  last: number,
  signal: AbortSignal,
): Promise<LineAuthor[]> {
  signal.throwIfAborted();
  const commit = revision(tip);
  validatePath(path);
  if (
    !Number.isSafeInteger(first) ||
    !Number.isSafeInteger(last) ||
    first < 1 ||
    last < first ||
    last - first >= AUTHOR_PAGE_LINES
  )
    throw Error("Git の行の範囲を指定してください。");
  const localRead = { signal, ignoreGrafts: true };
  if (
    (await gitReadLocalText(
      cwd,
      ["rev-parse", "--verify", "--end-of-options", `${commit}^{commit}`],
      localRead,
    )) !== commit
  )
    throw Error("Git のコミットを指定してください。");

  const output = await gitReadLocal(
    cwd,
    [
      "-c",
      "core.quotePath=true",
      "-c",
      "blame.showRoot=false",
      "blame",
      "--encoding=UTF-8",
      "--no-textconv",
      "--incremental",
      "--ignore-revs-file",
      "",
      `-L${first},${last}`,
      commit,
      "--",
      path,
    ],
    localRead,
  );
  // quotePath keeps the path records ASCII. Unused mailmap names may contain non-UTF-8 bytes.
  const { lines, boundaries } = blameLines(
    output.toString("utf8").replace(/\n$/, ""),
    first,
    last,
    commit.length,
  );
  const shallow = new Set<string>();
  for (const id of boundaries) {
    if ((await readCommitParents(cwd, id, signal)).length > 0) shallow.add(id);
  }
  const ids = [...new Set(lines.map((line) => line.commit))].filter(
    (id) => !shallow.has(id),
  );
  const commits = await commitDetails(cwd, ids, signal);
  signal.throwIfAborted();
  return lines.map((line) => {
    if (shallow.has(line.commit)) return { kind: "shallow" };
    const details = commits.get(line.commit);
    if (!details) throw Error("Git の変更者を読み取れません。");
    return { ...line, ...details };
  });
}

type CommitMetadata = Pick<
  CommitLineAuthor,
  "author" | "subject" | "authoredAt"
>;

// Blame applies the current worktree's .mailmap even for a fixed commit.
// Read the recorded identities in one batch, as in the commit history view.
async function commitDetails(cwd: string, ids: string[], signal: AbortSignal) {
  const commits = new Map<string, CommitMetadata>();
  if (!ids.length) return commits;
  const output = await gitReadLocal(
    cwd,
    [
      "log",
      "--no-walk=unsorted",
      "--no-patch",
      "--no-show-signature",
      "--no-notes",
      "--no-decorate",
      "--no-use-mailmap",
      "--no-color",
      "--encoding=UTF-8",
      "--format=%H%x00%an%x00%at%x00%s",
      "-z",
      ...ids,
      "--",
    ],
    { signal, ignoreGrafts: true },
  );
  const fields = output.toString("utf8").split("\0");
  if (fields.pop() !== "" || fields.length !== ids.length * 4)
    throw Error("Git の変更者を読み取れません。");
  for (let index = 0; index < fields.length; index += 4) {
    const [id, author, seconds, subject] = fields.slice(index, index + 4);
    const time = Number(seconds) * 1000;
    commits.set(id, {
      author,
      subject,
      authoredAt:
        seconds && !Number.isNaN(new Date(time).valueOf()) ? time : undefined,
    });
  }
  return commits;
}

function blameLines(
  output: string,
  first: number,
  last: number,
  oidLength: number,
) {
  const lines: Omit<CommitLineAuthor, keyof CommitMetadata>[] = [];
  const boundaries = new Set<string>();
  const fields = output.split("\n");
  for (let index = 0; index < fields.length;) {
    const header = /^([0-9a-f]+) ([1-9]\d*) ([1-9]\d*) ([1-9]\d*)$/.exec(
      fields[index++],
    );
    if (!header || header[1].length !== oidLength || /^0+$/.test(header[1]))
      throw Error("Git の行の由来を読み取れません。");
    const [, commit, source, target, count] = header;
    const sourceLine = Number(source);
    const targetLine = Number(target);
    const lineCount = Number(count);
    if (
      !Number.isSafeInteger(sourceLine + lineCount - 1) ||
      !Number.isSafeInteger(targetLine) ||
      !Number.isSafeInteger(lineCount) ||
      targetLine < first ||
      targetLine > last ||
      lineCount > last - targetLine + 1
    )
      throw Error("Git の行の由来を読み取れません。");

    // Git emits commit metadata only once, but previous and filename per group.
    const details = new Map<string, string>();
    while (index < fields.length && !fields[index].startsWith("filename ")) {
      const field = fields[index++];
      const space = field.indexOf(" ");
      details.set(
        space < 0 ? field : field.slice(0, space),
        field.slice(space + 1),
      );
    }
    const filename = fields[index++]?.slice("filename ".length);
    if (!filename) throw Error("Git の行の由来を読み取れません。");
    const original = originPath(filename);
    if (details.has("boundary")) boundaries.add(commit);
    const previousField = details.get("previous");
    let previous: CommitLineAuthor["previous"];
    if (previousField !== undefined) {
      const match = /^([0-9a-f]+) (.+)$/.exec(previousField);
      if (!match || match[1].length !== oidLength || /^0+$/.test(match[1]))
        throw Error("Git の行の由来を読み取れません。");
      previous = { commit: match[1], ...originPath(match[2]) };
    }
    for (let offset = 0; offset < lineCount; offset++) {
      const slot = targetLine - first + offset;
      if (lines[slot]) throw Error("Git の行の由来を読み取れません。");
      lines[slot] = {
        kind: "commit",
        commit,
        ...original,
        line: sourceLine + offset,
        ...(previous ? { previous } : {}),
      };
    }
  }
  for (let index = 0; index <= last - first; index++) {
    if (!lines[index]) throw Error("Git の行の由来を読み取れません。");
  }
  return { lines, boundaries };
}
