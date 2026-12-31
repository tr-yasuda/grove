import { historyFile, HistoryTextError } from "../git/diff.ts";
import { lineAuthors, AUTHOR_PAGE_LINES } from "../git/lineAuthors.ts";
import { resolveCommit } from "../git/revisionComparison.ts";
import { EditorFileTooLargeError } from "../git/validation.ts";

export type AuthorPageRequest = { line: number } & (
  | { tip: null; source: string }
  | { tip: string; source: null }
);

export async function authorPage(
  cwd: string,
  path: string,
  selection: AuthorPageRequest,
  signal: AbortSignal,
) {
  const tip = await resolveCommit(cwd, selection.tip ?? "HEAD", signal);
  const file = await historyFile(cwd, tip, path, signal).catch(
    (error: unknown) => {
      if (
        error instanceof EditorFileTooLargeError ||
        error instanceof HistoryTextError
      )
        return null;
      throw error;
    },
  );
  if (!file || file.symlink || /\r(?!\n)/u.test(file.text))
    return { kind: "unsupported" } as const;
  if (!file.exists) return { kind: "missing" } as const;
  if (!file.text) return { kind: "empty" } as const;
  const text = file.text.replaceAll("\r\n", "\n");
  const changed =
    selection.source !== null &&
    selection.source.replaceAll("\r\n", "\n") !== text;
  const line = changed ? 1 : selection.line;
  const first = line - ((line - 1) % AUTHOR_PAGE_LINES);
  // Count LF-delimited lines without splitting an entire newline-heavy file.
  const page: string[] = [];
  let total = 0;
  for (let begin = 0; begin < text.length;) {
    const next = text.indexOf("\n", begin);
    total++;
    if (total >= first && page.length < AUTHOR_PAGE_LINES)
      page.push(text.slice(begin, next === -1 ? text.length : next));
    if (next < 0) break;
    begin = next + 1;
  }
  if (line > total) return { kind: "range" } as const;
  const origins = await lineAuthors(
    cwd,
    tip,
    path,
    first,
    first + page.length - 1,
    signal,
  );
  return {
    kind: "authors" as const,
    tip,
    first,
    total,
    changed,
    rows: page.map((text, index) => ({ text, origin: origins[index] })),
  };
}
