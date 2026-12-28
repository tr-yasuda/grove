import { SourceMap } from "node:module";
import { dirname, relative, resolve } from "node:path";
import { z } from "zod";
import { fileTextVersion } from "../editor/location.ts";
import { utf8, validatePath } from "../git/validation.ts";

export type PreviewSourceLocation = {
  path: string;
  line: number;
  column: number;
  version: string;
};

// Vite のスクリプト本文にはインラインマップも含まれる。
// Chromium から本文を取り出す前に UTF-16 単位数で上限を適用する。
export const MAX_PREVIEW_SCRIPT_UNITS = 2 * 1024 * 1024;
const MAX_MAP_BASE64_UNITS = 1024 * 1024;
const MAX_MAPPINGS_UNITS = 256 * 1024;
const MAX_SCRIPT_URL_UNITS = 4096;
const sourceMapMediaType = "data:application/json;base64,";
const sourceMapComment = `\n//# sourceMappingURL=${sourceMapMediaType}`;
// Vite 8 の開発時の import 変換は、これらの前置きで位置がずれてもマップを更新しない。
const viteUnmappedPrefixes = [
  "import.meta.env = ",
  "import { createHotContext as __vite__createHotContext ",
  "import { injectQuery as __vite__injectQuery ",
  "function __vite__injectQuery(",
  "import __variableDynamicImportRuntimeHelper from ",
];
const viteUnmappedGlobImport =
  /^import (?:\* as |\{ [^}\r\n]+ as )__vite_glob_/;
const mappingVlq = "(?:[g-z0-9+/]{0,5}[A-Za-f]|[g-z0-9+/]{6}[A-D])";
const mappingSegment = new RegExp(`^(?:${mappingVlq}|${mappingVlq}{4,5})$`);

const sourceMap = z.object({
  version: z.literal(3),
  sources: z.tuple([z.string().min(1).max(MAX_SCRIPT_URL_UNITS)]),
  sourcesContent: z.tuple([z.string()]),
  sourceRoot: z.literal("").optional(),
  mappings: z.string().min(1).max(MAX_MAPPINGS_UNITS),
  sections: z.never().optional(),
  x_groveViteIdentity: z.literal(true).optional(),
});

function validMappings(mappings: string) {
  // Node.js は不足した値や 32 ビットを超える VLQ も位置に変換することがある。
  // ソースマップの各セグメントは 1、4、5 個の値のいずれかで構成される。
  return mappings
    .split(";")
    .every(
      (row) =>
        row === "" ||
        row.split(",").every((segment) => mappingSegment.test(segment)),
    );
}

function containsPathControl(value: string) {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export function isInlinePreviewMap(value: string) {
  return (
    value.startsWith(sourceMapMediaType) &&
    value.length - sourceMapMediaType.length <= MAX_MAP_BASE64_UNITS
  );
}

export function previewScriptPath(
  url: string,
  endpoint: { origin: string; url: string; cwd: string; root: string },
) {
  if (url.length > MAX_SCRIPT_URL_UNITS) return;
  const parsed = URL.parse(url);
  const base = new URL(endpoint.url).pathname;
  if (
    parsed?.origin !== endpoint.origin ||
    parsed.protocol !== "http:" ||
    parsed.username ||
    parsed.password ||
    !parsed.pathname.startsWith(base) ||
    /%2f|%5c/i.test(parsed.pathname)
  )
    return;
  try {
    const served = decodeURIComponent(parsed.pathname.slice(base.length));
    if (
      served.includes("\\") ||
      containsPathControl(served) ||
      !/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(served)
    )
      return;
    if (!served.startsWith("@fs/")) validatePath(served);
    const absolute = served.startsWith("@fs/")
      ? resolve("/", served.slice("@fs/".length))
      : resolve(endpoint.root, served);
    const path = relative(endpoint.cwd, absolute);
    validatePath(path);
    if (path.split("/").includes("node_modules")) return;
    return path;
  } catch {
    return;
  }
}

export function mappedPreviewSource(
  script: string,
  path: string,
  cwd: string,
  generatedLine: number,
  generatedColumn: number,
): PreviewSourceLocation | undefined {
  if (script.length > MAX_PREVIEW_SCRIPT_UNITS) return;
  const commentStart = script.lastIndexOf(sourceMapComment);
  if (commentStart < 0) return;
  const generated = script.slice(0, commentStart).replace(/^\uFEFF/, "");
  if (
    viteUnmappedPrefixes.some((prefix) => generated.startsWith(prefix)) ||
    viteUnmappedGlobImport.test(generated)
  )
    return;
  const encoded = script
    .slice(commentStart + sourceMapComment.length)
    .trimEnd();
  if (
    encoded.length > MAX_MAP_BASE64_UNITS ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)
  )
    return;

  try {
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.toString("base64") !== encoded) return;
    const map = sourceMap.safeParse(JSON.parse(utf8(bytes)));
    if (!map.success) return;
    const {
      mappings,
      sources: [source],
      sourcesContent: [original],
      x_groveViteIdentity,
    } = map.data;
    const servedPath = resolve(cwd, path);
    if (
      /[:\\]/.test(source) ||
      containsPathControl(source) ||
      resolve(dirname(servedPath), source) !== servedPath ||
      /[\u2028\u2029\uD800-\uDFFF]/u.test(original) ||
      !validMappings(mappings)
    )
      return;

    const entry = new SourceMap({
      version: 3,
      // Node.js 24 は区切りのない末尾の 1 フィールドを元位置付きと解釈する。
      mappings: `${mappings};`,
      file: path,
      sources: [path],
      sourcesContent: [],
      sourceRoot: "",
      names: [],
    }).findEntry(generatedLine, generatedColumn);
    // findEntry はマッピングがない行でも前の行の項目を返すことがある。
    if (
      !("generatedLine" in entry) ||
      entry.generatedLine !== generatedLine ||
      entry.generatedColumn < 0 ||
      entry.originalSource !== path ||
      entry.originalLine === undefined ||
      !Number.isSafeInteger(entry.originalLine) ||
      entry.originalLine < 0 ||
      entry.originalColumn === undefined ||
      !Number.isSafeInteger(entry.originalColumn) ||
      entry.originalColumn < 0
    )
      return;

    let column = entry.originalColumn;
    if (x_groveViteIdentity) {
      // Import の書き換えで列がずれるため、原本と配信本文で同じ行を読める場合だけ開く。
      const originalLines = original.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
      const generatedLines = generated.split(/\r\n|\r|\n/);
      const originalLine = originalLines[entry.originalLine];
      if (
        originalLines.length !== generatedLines.length ||
        entry.originalLine !== generatedLine ||
        originalLine === undefined ||
        originalLine !== generatedLines[generatedLine] ||
        generatedColumn > originalLine.length
      )
        return;
      column = generatedColumn;
    }

    return {
      path,
      line: entry.originalLine + 1,
      column: column + 1,
      version: fileTextVersion(original),
    };
  } catch {
    return;
  }
}
