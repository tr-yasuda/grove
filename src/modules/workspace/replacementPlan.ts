import { z } from "zod";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import {
  editorLines,
  fileTextVersion,
  isTextEditorPath,
} from "../editor/location.ts";
import { checked, fileIdentity, readCheckedBytes } from "../git/files.ts";
import { assertEditorSize, text, validatePath } from "../git/validation.ts";
import { listSearchPaths, searchTextQuery } from "./searchText.ts";

export const MAX_REPLACEMENT_LINES = 100;
export const MAX_REPLACEMENT_UNITS = 4096;
export const MAX_PLAN_BYTES = 32 * 1024 * 1024;
export const MAX_PREVIEW_LINE_UNITS = 1024;
// Even one line can contain millions of single-character matches.
const MATCHES_PER_SLICE = 8192;

export const fileFingerprint = z.string().regex(/^[a-f0-9]{64}$/);
export const textReplacementRequest = z
  .object({
    query: searchTextQuery,
    replacement: z
      .string()
      .max(MAX_REPLACEMENT_UNITS)
      .refine((value) => !/[\r\n\0\p{Surrogate}]/u.test(value)),
    rows: z
      .array(
        z
          .object({
            path: z.string().transform((path) => {
              validatePath(path);
              return path;
            }),
            line: z.int().positive(),
            version: fileFingerprint,
            identity: fileFingerprint,
          })
          .strict(),
      )
      .min(1)
      .max(MAX_REPLACEMENT_LINES),
  })
  .strict();
export type TextReplacementRequest = z.infer<typeof textReplacementRequest>;

export type LineReplacement = {
  line: number;
  column?: number;
  before: string;
  after: string;
  count: number;
  excerpt?: true;
};

export type PlannedReplacement = {
  path: string;
  before: string;
  after: string;
  original: string;
  changes: LineReplacement[];
};

export class StaleReplacement extends Error {}

export function staleReplacement(path?: string) {
  return new StaleReplacement(
    path === undefined
      ? "置換の確認が失効しました。検索結果から差分を確認し直してください。"
      : `ファイルが変わりました。検索し直してください。 ${path}`,
  );
}

export async function readReplacementFile(cwd: string, path: string) {
  const file = await checked(cwd, path);
  return { content: text(await readCheckedBytes(file)), stat: file.stat };
}

export async function assertSearchScope(cwd: string, paths: Iterable<string>) {
  const listed = new Set(
    (await listSearchPaths(cwd)).toString("latin1").split("\0"),
  );
  for (const path of paths) {
    if (
      !isTextEditorPath(path) ||
      !listed.has(Buffer.from(path).toString("latin1"))
    )
      throw staleReplacement(path);
  }
}

export async function prepareReplacement(
  cwd: string,
  input: TextReplacementRequest,
) {
  const { query, replacement, rows } = textReplacementRequest.parse(input);
  if (query === replacement) throw Error("置換前後の文字列が同じです。");
  const files = new Map<
    string,
    { version: string; identity: string; lines: Set<number> }
  >();
  for (const { path, line, version, identity } of rows) {
    const selection = files.get(path);
    if (!selection)
      files.set(path, { version, identity, lines: new Set([line]) });
    else {
      if (selection.version !== version || selection.identity !== identity)
        throw staleReplacement(path);
      selection.lines.add(line);
    }
  }

  await assertSearchScope(cwd, files.keys());
  const prepared: PlannedReplacement[] = [];
  let totalBytes = 0;
  const needle = Buffer.from(query);
  const substitute = Buffer.from(replacement);
  const deltaBytes = substitute.length - needle.length;
  for (const [path, selection] of files) {
    const { content: before, stat } = await readReplacementFile(cwd, path);
    if (
      fileTextVersion(before) !== selection.version ||
      fileIdentity(stat) !== selection.identity
    )
      throw staleReplacement(path);
    let sizeBytes = stat.size;
    let startOfUnchanged = 0;
    const fileParts: string[] = [];
    const changes: LineReplacement[] = [];
    for await (const row of editorLines(
      before,
      Math.min(...selection.lines),
      query,
    )) {
      if (!selection.lines.has(row.line)) continue;
      const originalLine = before.slice(row.start, row.end);
      const originalBytes = Buffer.from(originalLine);
      const count = await countMatches(originalBytes, needle);
      sizeBytes += count * deltaBytes;
      assertEditorSize(sizeBytes);
      if (totalBytes + stat.size + sizeBytes > MAX_PLAN_BYTES)
        throw Error(
          "置換前後のファイルが合計 32 MiB を超えます。選ぶ行を減らしてください。",
        );
      const updatedLine = await replaceMatches(
        originalBytes,
        needle,
        substitute,
        count,
      );
      const contextStart = Math.max(0, row.column - 1 - 72);
      const excerpt =
        contextStart > 0 ||
        originalLine.length > MAX_PREVIEW_LINE_UNITS ||
        updatedLine.length > MAX_PREVIEW_LINE_UNITS;
      changes.push({
        line: row.line,
        before: excerpt
          ? lineExcerpt(originalLine, contextStart)
          : originalLine,
        after: excerpt ? lineExcerpt(updatedLine, contextStart) : updatedLine,
        count,
        ...(excerpt ? { excerpt: true } : {}),
      });
      fileParts.push(before.slice(startOfUnchanged, row.start), updatedLine);
      startOfUnchanged = row.end;
      if (changes.length === selection.lines.size) break;
    }
    if (changes.length !== selection.lines.size) throw staleReplacement(path);
    fileParts.push(before.slice(startOfUnchanged));
    totalBytes += stat.size + sizeBytes;
    prepared.push({
      path,
      before,
      after: fileParts.join(""),
      original: selection.identity,
      changes,
    });
  }
  return prepared;
}

function lineExcerpt(line: string, start: number) {
  if (start > 0 && (line.codePointAt(start - 1) ?? 0) > 0xffff) start--;
  let end = start + MAX_PREVIEW_LINE_UNITS;
  if ((line.codePointAt(end - 1) ?? 0) > 0xffff) end++;
  return (
    (start ? "…" : "") + line.slice(start, end) + (end < line.length ? "…" : "")
  );
}

async function countMatches(source: Buffer, needle: Buffer) {
  let count = 0;
  for (
    let match = source.indexOf(needle);
    match >= 0;
    match = source.indexOf(needle, match + needle.length)
  ) {
    count++;
    if (count % MATCHES_PER_SLICE === 0) await yieldToEventLoop();
  }
  return count;
}

async function replaceMatches(
  source: Buffer,
  needle: Buffer,
  substitute: Buffer,
  count: number,
) {
  const output = Buffer.allocUnsafe(
    source.length + count * (substitute.length - needle.length),
  );
  let start = 0;
  let written = 0;
  for (let index = 1; index <= count; index++) {
    const match = source.indexOf(needle, start);
    if (match > start) written += source.copy(output, written, start, match);
    if (substitute.length) written += substitute.copy(output, written);
    start = match + needle.length;
    if (index % MATCHES_PER_SLICE === 0) await yieldToEventLoop();
  }
  source.copy(output, written, start);
  return output.toString("utf8");
}
