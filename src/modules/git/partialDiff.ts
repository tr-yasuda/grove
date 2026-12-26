import { git, gitText } from "./cli.ts";
import { pathFields } from "./pathFields.ts";
import { revision } from "./validation.ts";

// Compare the displayed worktree snapshot directly to the index. Renames,
// additions and deletions do not have a matching file on both sides.
export async function partialPaths(cwd: string, target: string) {
  return pathFields(
    await git(cwd, [
      "diff",
      "--cached",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      "--name-only",
      "--diff-filter=M",
      "-z",
      revision(target),
      "--",
    ]),
  );
}

export type PartialAction = "stage" | "discard";
type Span = { start: number; count: number };
export type Hunk = { before: Span; after: Span; patch: string };
function span(line: string, length = "1"): Span {
  const count = Number(length);
  return { start: Number(line) - (count ? 1 : 0), count };
}

// Git computes line boundaries and context. Only offsets from this local
// comparison are used. No renderer-supplied patch or path enters git apply.
export async function diffHunks(
  cwd: string,
  index: string,
  work: string,
): Promise<Hunk[]> {
  const patch = await gitText(cwd, [
    "-c",
    "color.ui=false",
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--text",
    "--unified=3",
    index,
    work,
    "--",
  ]);
  const headers = Array.from(
    patch.matchAll(/(?<=\n)@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/g),
  );
  if (!headers.length && index !== work)
    throw Error("変更箇所を判定できません。");
  return headers.map((header, i) => ({
    before: span(header[1], header[2]),
    after: span(header[3], header[4]),
    patch: patch.slice(header.index, headers[i + 1]?.index),
  }));
}

function range(contents: string, { start, count }: Span) {
  let offset = 0;
  function skip(lines: number) {
    for (let i = 0; i < lines; i++) {
      if (offset >= contents.length) throw Error("差分の行範囲が不正です。");
      const end = contents.indexOf("\n", offset);
      offset = end < 0 ? contents.length : end + 1;
    }
    return offset;
  }
  return [skip(start), skip(count)];
}

export function applyHunk(
  action: PartialAction,
  hunk: Hunk,
  staged: string,
  work: string,
) {
  const [indexStart, indexEnd] = range(staged, hunk.before);
  const [workStart, workEnd] = range(work, hunk.after);
  return action === "stage"
    ? staged.slice(0, indexStart) +
        work.slice(workStart, workEnd) +
        staged.slice(indexEnd)
    : work.slice(0, workStart) +
        staged.slice(indexStart, indexEnd) +
        work.slice(workEnd);
}
