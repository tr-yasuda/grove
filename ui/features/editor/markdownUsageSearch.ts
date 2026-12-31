import { markdownStartLine } from "../preview/markdownStartLine.ts";
import { markdownHeadings } from "../preview/markdownHeadings.ts";
import { markdownUsageLinks } from "../preview/markdownUsageLinks.ts";
import { BoundedTableTokenizer } from "../preview/markdownTableTokenizer.ts";
import { textVersion } from "./textVersion.ts";

export type MarkdownUsageMatch = {
  path: string;
  line: number;
  column: number;
  excerpt: string;
  version?: string;
};
export type MarkdownUsageResult =
  | { kind: "missing" | "size" | "timeout" }
  | {
      kind: "matches";
      label: string;
      slug: string;
      path: string;
      localOnly: boolean;
      matches: MarkdownUsageMatch[];
      unread: number;
      omitted: number;
      limited: boolean;
    };
export type MarkdownUsageQuery = {
  source: string;
  path: string;
  line: number;
  files: readonly string[];
  localOnly: boolean;
};

// 各ファイルを順に読み、解析対象と画面へ返す抜粋を作業ツリーの規模にかかわらず制限する。
const maxDocuments = 256;
const maxDocumentBytes = 512 * 1024;
const maxSearchBytes = 8 * 1024 * 1024;
const maxMatches = 100;

export async function findMarkdownUsages(
  query: MarkdownUsageQuery,
  read: (path: string, maxBytes: number) => Promise<string>,
): Promise<MarkdownUsageResult> {
  const { source, path, line, localOnly } = query;
  const bytes = new TextEncoder();
  if (bytes.encode(source).length > maxDocumentBytes) return { kind: "size" };
  if (line <= markdownStartLine(source.split(/\r\n?|\n/)))
    return { kind: "missing" };
  const { headings } = markdownHeadings(source, new BoundedTableTokenizer());
  const heading = headings.find((h) => h.line === line);
  if (!heading?.slug) return { kind: "missing" };
  const { label, slug } = heading;
  const matches: MarkdownUsageMatch[] = [];
  const result = {
    kind: "matches" as const,
    label,
    slug,
    path,
    localOnly,
    matches,
    unread: 0,
    omitted: 0,
    limited: false,
  };
  const paths = new Set([path]);
  if (!localOnly)
    for (const file of query.files) {
      if (!/\.(md|markdown)$/i.test(file) || paths.has(file)) continue;
      if (paths.size >= maxDocuments) {
        result.limited = true;
        break;
      }
      paths.add(file);
    }
  let remaining = maxSearchBytes;
  for (const file of paths) {
    if (!remaining) {
      result.limited = true;
      break;
    }
    try {
      const budget = Math.min(remaining, maxDocumentBytes);
      const doc = file === path ? source : await read(file, budget);
      const size = bytes.encode(doc).length;
      if (size > budget) throw Error("Markdown document too large");
      remaining -= size;
      const { links, omitted } = markdownUsageLinks(doc, file);
      result.omitted += omitted;
      const lines = doc.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
      let version: string | undefined;
      for (const link of links) {
        if (link.path !== path || link.fragment !== slug) continue;
        if (matches.length === maxMatches) {
          result.limited = true;
          return result;
        }
        if (file !== path) version ??= await textVersion(doc);
        const { line, column } = link;
        const text = lines[line - 1];
        const start = Math.max(0, column - 1 - 48);
        const excerpt = text.slice(start, column - 1 + 112);
        matches.push({ path: file, line, column, excerpt, version });
      }
    } catch (error) {
      if (file === path) throw error;
      result.unread++;
    }
  }
  return result;
}
