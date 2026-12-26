import { createHash } from "node:crypto";
import { z } from "zod";
import { git } from "../git/cli.ts";
import { checked, readCheckedBytes } from "../git/files.ts";
import { text, utf8 } from "../git/validation.ts";
import {
  editorLines,
  fileTextVersion,
  isTextEditorPath,
  type WorktreeLocation,
} from "../editor/location.ts";

export const searchTextQuery = z
  .string()
  .min(1)
  .max(512)
  .refine((query) => !/[\r\n\0\p{Surrogate}]/u.test(query));

// A scan queues alongside saves on this worktree. Bound disk reads even if
// the term never matches, and keep the result payload small enough for IPC.
const MAX_SEARCH_PATHS = 4096;
const MAX_SEARCH_BYTES = 32 * 1024 * 1024;
const MAX_MATCHED_LINES = 100;
const CONTEXT_UNITS = 72;

export type TextMatch = WorktreeLocation & {
  column: number;
  version: string;
  before: string;
  match: string;
  after: string;
};
const searchVersion = z.string().regex(/^[a-f0-9]{64}$/);
export const searchTextCursor = z
  .object({
    listing: searchVersion,
    offset: z.int().nonnegative(),
    file: z
      .object({ line: z.int().positive(), version: searchVersion })
      .strict()
      .optional(),
  })
  .strict();
export type SearchTextCursor = z.infer<typeof searchTextCursor>;
export type TextSearch = {
  matches: TextMatch[];
  omitted: number;
  limit?: "matches" | "scan";
  next?: SearchTextCursor;
  changed?: true;
};

function excerpt(
  content: string,
  start: number,
  end: number,
  column: number,
  query: string,
) {
  const matchStart = start + column - 1;
  const matchEnd = matchStart + query.length;
  let contextStart = Math.max(start, matchStart - CONTEXT_UNITS);
  let contextEnd = Math.min(end, matchEnd + CONTEXT_UNITS);
  // Include both UTF-16 units when an excerpt boundary lands inside a pair.
  if (
    contextStart > start &&
    (content.codePointAt(contextStart - 1) ?? 0) > 0xffff
  )
    contextStart--;
  if (contextEnd < end && (content.codePointAt(contextEnd - 1) ?? 0) > 0xffff)
    contextEnd++;
  return {
    before:
      (contextStart > start ? "…" : "") +
      content.slice(contextStart, matchStart),
    match: query,
    after: content.slice(matchEnd, contextEnd) + (contextEnd < end ? "…" : ""),
  };
}

export async function searchText(
  cwd: string,
  session: string,
  term: string,
  cursor?: SearchTextCursor,
  signal?: AbortSignal,
): Promise<TextSearch> {
  const query = searchTextQuery.parse(term);
  const listing = await git(
    cwd,
    [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "--deduplicate",
      "-z",
    ],
    undefined,
    undefined,
    signal,
  );
  signal?.throwIfAborted();
  const listingVersion = createHash("sha256")
    .update(JSON.stringify([session, query]))
    .update(listing)
    .digest("hex");
  const changed: TextSearch = { matches: [], omitted: 0, changed: true };
  if (
    cursor &&
    (cursor.listing !== listingVersion ||
      cursor.offset >= listing.length ||
      (cursor.offset > 0 && listing[cursor.offset - 1] !== 0))
  )
    return changed;

  const result: TextSearch = { matches: [], omitted: 0 };
  let bytes = 0;
  let paths = 0;
  function scanLimit(offset: number): TextSearch {
    return {
      ...result,
      limit: "scan",
      next: { listing: listingVersion, offset },
    };
  }

  for (let offset = cursor?.offset ?? 0; offset < listing.length;) {
    signal?.throwIfAborted();
    const pathOffset = offset;
    if (paths++ === MAX_SEARCH_PATHS) return scanLimit(pathOffset);
    const end = listing.indexOf(0, offset);
    if (end < 0) throw Error("作業ツリーのファイル一覧が途中で途切れました。");
    const encodedPath = listing.subarray(offset, end);
    offset = end + 1;
    const previousPage =
      cursor?.offset === pathOffset ? cursor.file : undefined;
    let path: string;
    let content: string;
    try {
      path = utf8(encodedPath);
      if (!isTextEditorPath(path)) continue;
      const file = await checked(cwd, path);
      signal?.throwIfAborted();
      if (bytes + file.stat.size > MAX_SEARCH_BYTES)
        return scanLimit(pathOffset);
      bytes += file.stat.size;
      const buffer = await readCheckedBytes(file);
      signal?.throwIfAborted();
      if (buffer.includes(0)) {
        if (previousPage) return changed;
        continue;
      }
      content = text(buffer);
    } catch (error) {
      signal?.throwIfAborted();
      if (previousPage) return changed;
      // Tracked paths can be absent from the current worktree.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") result.omitted++;
      continue;
    }

    let version: string | undefined;
    if (previousPage) {
      version = fileTextVersion(content);
      if (version !== previousPage.version) return changed;
    }
    for await (const { line, column, start, end } of editorLines(
      content,
      previousPage?.line ?? 1,
      query,
      signal,
    )) {
      version ??= fileTextVersion(content);
      if (result.matches.length === MAX_MATCHED_LINES)
        return {
          ...result,
          limit: "matches",
          next: {
            listing: listingVersion,
            offset: pathOffset,
            file: { line, version },
          },
        };
      result.matches.push({
        session,
        path,
        line,
        column,
        version,
        ...excerpt(content, start, end, column, query),
      });
    }
  }
  signal?.throwIfAborted();
  return result;
}
