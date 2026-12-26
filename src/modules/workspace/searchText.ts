import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { z } from "zod";
import { git } from "../git/cli.ts";
import { checked, fileIdentity, readCheckedBytes } from "../git/files.ts";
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
  identity: string;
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
  match: string,
) {
  const matchStart = start + column - 1;
  const matchEnd = matchStart + match.length;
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
    match,
    after: content.slice(matchEnd, contextEnd) + (contextEnd < end ? "…" : ""),
  };
}

export function listSearchPaths(cwd: string, signal?: AbortSignal) {
  return git(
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
}

type MatchingLine = {
  line: number;
  column: number;
  start: number;
  end: number;
  match: string;
};

export async function scanWorktreeText(
  cwd: string,
  session: string,
  listing: Buffer,
  search: {
    key: string;
    accepts: (path: string) => boolean;
    maxFileBytes?: number;
    lines: (
      path: string,
      content: string,
      fromLine: number,
      signal?: AbortSignal,
    ) =>
      | AsyncIterable<MatchingLine>
      | Promise<AsyncIterable<MatchingLine> | undefined>;
  },
  cursor?: SearchTextCursor,
  signal?: AbortSignal,
): Promise<TextSearch> {
  signal?.throwIfAborted();
  const listingVersion = createHash("sha256")
    .update(JSON.stringify([session, search.key]))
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
    let stat: Stats;
    let version: string | undefined;
    try {
      path = utf8(encodedPath);
      if (!search.accepts(path)) continue;
      const file = await checked(cwd, path);
      signal?.throwIfAborted();
      if (
        search.maxFileBytes !== undefined &&
        file.stat.size > search.maxFileBytes
      ) {
        if (previousPage) return changed;
        result.omitted++;
        continue;
      }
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
      stat = file.stat;
      if (previousPage) {
        version = fileTextVersion(content);
        if (version !== previousPage.version) return changed;
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (previousPage) return changed;
      // Tracked paths can be absent from the current worktree.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") result.omitted++;
      continue;
    }

    const matchingLines = await search.lines(
      path,
      content,
      previousPage?.line ?? 1,
      signal,
    );
    signal?.throwIfAborted();
    if (!matchingLines) {
      if (previousPage) return changed;
      result.omitted++;
      continue;
    }
    let identity: string | undefined;
    for await (const { line, column, start, end, match } of matchingLines) {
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
      identity ??= fileIdentity(stat);
      result.matches.push({
        session,
        path,
        line,
        column,
        version,
        identity,
        ...excerpt(content, start, end, column, match),
      });
    }
  }
  signal?.throwIfAborted();
  return result;
}

export async function searchText(
  cwd: string,
  session: string,
  term: string,
  cursor?: SearchTextCursor,
  signal?: AbortSignal,
): Promise<TextSearch> {
  const query = searchTextQuery.parse(term);
  return scanWorktreeText(
    cwd,
    session,
    await listSearchPaths(cwd, signal),
    {
      key: JSON.stringify(["text", query]),
      accepts: isTextEditorPath,
      lines: async function* (_path, content, fromLine, signal) {
        for await (const line of editorLines(content, fromLine, query, signal))
          yield { ...line, match: query };
      },
    },
    cursor,
    signal,
  );
}
