import { createHash } from "node:crypto";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { checkoutEntryStat, read } from "../git/files.ts";
import type { JavaSourceSnapshot } from "../java/jpaSources.ts";
import type { WebpackAliasLocation } from "../webpack/contracts.ts";
import type { SymbolConfigVersion } from "./symbolConfigFiles.ts";

export type WorktreeLocation = {
  session: string;
  path: string;
  line: number;
  column?: number;
  version?: string;
  sourceFile?: { path: string; version: string };
  fxmlScope?: { controller: string; version: string };
  absentPath?: string;
  jspConfigVersion?: string | null;
  javaSnapshot?: JavaSourceSnapshot;
  symbolConfigs?: readonly SymbolConfigVersion[];
  symbolMissingSources?: readonly string[];
  webpackAlias?: WebpackAliasLocation;
  mavenPomReference?: { line: number; column: number; chainVersion: string };
  gradleCatalogReference?: { line: number; column: number };
};

export function isTextEditorPath(path: string) {
  return !/\.(png|jpe?g|gif|webp|ico|class)$/i.test(path);
}

export function fileTextVersion(content: string) {
  return createHash("sha256").update(content).digest("hex");
}

// Line validation runs in Electron's main process, where an 8 MiB file of
// newlines can otherwise delay IPC for unrelated worktrees.
const LINE_SCAN_CHUNK_UNITS = 256 * 1024;

// Monaco counts UTF-16 columns, treats CRLF as one line break, and strips
// the leading BOM from its first line.
export async function* editorLines(
  content: string,
  fromLine: number,
  query?: string,
  signal?: AbortSignal,
) {
  let start = content.charCodeAt(0) === 0xfeff ? 1 : 0;
  let line = 1;
  let match = query === undefined ? -1 : content.indexOf(query, start);
  if (query !== undefined && match === -1) return;
  let nextYield = start + LINE_SCAN_CHUNK_UNITS;
  for (let end = start; end <= content.length; end++) {
    if (end >= nextYield) {
      nextYield = end + LINE_SCAN_CHUNK_UNITS;
      await yieldToEventLoop();
      signal?.throwIfAborted();
    }
    const code = content.charCodeAt(end);
    if (code !== 10 && code !== 13 && end < content.length) continue;
    if (line >= fromLine && (query === undefined || match < end))
      yield {
        line,
        start,
        end,
        column: query === undefined ? 1 : match - start + 1,
      };
    const crlf = code === 13 && content.charCodeAt(end + 1) === 10;
    if (crlf) end++;
    start = end + 1;
    line++;
    if (query !== undefined && match < start) {
      match = content.indexOf(query, start);
      if (match === -1) return;
    }
  }
}

export async function readWorktreeLocation(
  cwd: string,
  { path, version, line, column = 1, sourceFile, absentPath }: WorktreeLocation,
  exactColumn = false,
) {
  if (!isTextEditorPath(path)) return undefined;
  const content = await read(cwd, path);
  if (version !== undefined && version !== fileTextVersion(content))
    return undefined;
  if (line < 1 || column < 1) return undefined;
  const { value: row } = await editorLines(content, line).next();
  if (!row || column > row.end - row.start + 1) return undefined;
  // Monaco rounds a column inside a surrogate pair to its first code unit.
  if (
    exactColumn &&
    column > 1 &&
    (content.charCodeAt(row.start + column - 2) & 0xfc00) === 0xd800 &&
    (content.charCodeAt(row.start + column - 1) & 0xfc00) === 0xdc00
  )
    return undefined;
  if (
    sourceFile &&
    fileTextVersion(await read(cwd, sourceFile.path)) !== sourceFile.version
  )
    return undefined;
  if (absentPath && (await checkoutEntryStat(cwd, absentPath)))
    return undefined;
  return { content };
}
