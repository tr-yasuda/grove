import { fileURLToPath } from "node:url";
import { isAbsolute, relative, sep } from "node:path";
import { z } from "zod";
import { validatePath } from "../git/validation.ts";
import {
  languageServerPosition,
  type Completion,
  type Diagnostic,
  type Position,
  type Range,
  type SupportedFeature,
  type Target,
} from "./contracts.ts";

const MAX_RESULTS = 100;
const MAX_HOVER_CHARS = 8_000;
const MAX_RESULT_TEXT_CHARS = 2_000;

export function comparePositions(left: Position, right: Position) {
  return left.line - right.line || left.character - right.character;
}

export const languageServerRange = z
  .object({ start: languageServerPosition, end: languageServerPosition })
  .refine(({ start, end }) => comparePositions(start, end) <= 0);
const uri = z.string().max(16_384);
const diagnostics = z.object({
  uri,
  version: z.int().nullable().optional(),
  diagnostics: z.array(z.unknown()),
});
const diagnostic = z.object({
  range: languageServerRange,
  severity: z.int().min(1).max(4).optional(),
  message: z.string(),
});
const location = z.union([
  z
    .object({ uri, range: languageServerRange })
    .transform((value) => ({ uri: value.uri, range: value.range })),
  z
    .object({ targetUri: uri, targetSelectionRange: languageServerRange })
    .transform((value) => ({
      uri: value.targetUri,
      range: value.targetSelectionRange,
    })),
]);
const edit = z.union([
  z.object({ range: languageServerRange, newText: z.string() }),
  z
    .object({ replace: languageServerRange, newText: z.string() })
    .transform((value) => ({
      range: value.replace,
      newText: value.newText,
    })),
]);
const item = z.object({
  label: z.string(),
  detail: z.string().optional(),
  insertText: z.string().optional(),
  insertTextFormat: z.int().optional(),
  textEdit: edit.optional(),
  textEditText: z.string().optional(),
  additionalTextEdits: z.array(z.unknown()).optional(),
  command: z.unknown().optional(),
});
const tailwindSuggestAgain = z
  .object({
    title: z.string(),
    command: z.literal("editor.action.triggerSuggest"),
    arguments: z.tuple([]).optional(),
  })
  .strict();
const completionList = z.object({
  items: z.array(z.unknown()),
  itemDefaults: z.unknown().optional(),
});
const completionDefaults = z.object({
  editRange: z.union([
    languageServerRange,
    z
      .object({ insert: languageServerRange, replace: languageServerRange })
      .transform(({ replace }) => replace),
  ]),
});
const marked = z.union([
  z.string(),
  z.object({ value: z.string() }).transform(({ value }) => value),
]);
const hover = z.object({ contents: z.union([marked, z.array(marked)]) });
const enabled = z
  .union([z.boolean(), z.object({})])
  .transform((value) => value !== false);
const initialize = z.object({
  capabilities: z.object({
    positionEncoding: z.string().optional(),
    textDocumentSync: z
      .union([
        z.union([z.literal(0), z.literal(1), z.literal(2)]),
        z.object({
          openClose: z.boolean().optional(),
          change: z
            .union([z.literal(0), z.literal(1), z.literal(2)])
            .optional(),
          save: z
            .union([
              z.boolean(),
              z.object({ includeText: z.boolean().optional() }),
            ])
            .optional(),
        }),
      ])
      .optional(),
    hoverProvider: enabled.optional(),
    documentSymbolProvider: enabled.optional(),
    callHierarchyProvider: enabled.optional(),
    definitionProvider: enabled.optional(),
    referencesProvider: enabled.optional(),
    implementationProvider: enabled.optional(),
    completionProvider: z.object({}).optional(),
  }),
});

export function capabilities(value: unknown) {
  const { capabilities: server } = initialize.parse(value);
  if (server.positionEncoding && server.positionEncoding !== "utf-16") return;
  const requested = server.textDocumentSync;
  const sync =
    typeof requested === "number"
      ? requested
      : requested?.openClose && requested.change;
  if (!sync) return;
  const features: SupportedFeature[] = [];
  if (server.definitionProvider) features.push("definition");
  if (server.referencesProvider) features.push("references");
  if (server.implementationProvider) features.push("implementation");
  if (server.completionProvider) features.push("completion");
  if (server.hoverProvider) features.push("hover");
  if (server.documentSymbolProvider) features.push("documentSymbol");
  if (server.callHierarchyProvider) features.push("callHierarchy");
  const saveCapability = typeof requested === "object" ? requested.save : false;
  const save = saveCapability
    ? {
        includeText:
          typeof saveCapability === "object" &&
          saveCapability.includeText === true,
      }
    : undefined;
  return { sync, features, save };
}

export function validPosition(
  lines: readonly string[],
  { line, character }: Position,
) {
  const row = lines[line];
  if (row === undefined || character > row.length) return false;
  const nextUnit = row.charCodeAt(character);
  return nextUnit < 0xdc00 || nextUnit > 0xdfff || Number.isNaN(nextUnit);
}

function alignedPosition(lines: readonly string[], position: Position) {
  const row = lines[position.line];
  if (row === undefined) return;
  const clipped = {
    ...position,
    character: Math.min(position.character, row.length),
  };
  if (validPosition(lines, clipped)) return clipped;
}

export function alignedRange(lines: readonly string[], value: Range) {
  const start = alignedPosition(lines, value.start);
  const end = alignedPosition(lines, value.end);
  if (start && end) return { start, end };
}

export function published(
  value: unknown,
  cwd: string,
  path: string,
  version: number,
  lines: readonly string[],
) {
  const parsed = diagnostics.safeParse(value);
  if (!parsed.success || worktreePathForUri(cwd, parsed.data.uri) !== path)
    return;
  if (parsed.data.version === null || parsed.data.version === undefined)
    return { kind: "unversioned" } as const;
  if (parsed.data.version !== version) return;
  const issues: Diagnostic[] = [];
  for (const candidate of parsed.data.diagnostics.slice(0, MAX_RESULTS)) {
    const result = diagnostic.safeParse(candidate);
    if (!result.success) continue;
    const range = alignedRange(lines, result.data.range);
    if (range)
      issues.push({
        range,
        severity: result.data.severity ?? 1,
        message: result.data.message.slice(0, MAX_RESULT_TEXT_CHARS),
      });
  }
  return {
    kind: "results",
    issues,
    total: parsed.data.diagnostics.length,
  } as const;
}
export type DiagnosticState = ReturnType<typeof published>;

export function worktreePathForUri(cwd: string, documentUri: string) {
  try {
    const url = new URL(documentUri);
    if (
      url.protocol !== "file:" ||
      (url.hostname && url.hostname !== "localhost") ||
      url.search ||
      url.hash ||
      url.username ||
      url.password
    )
      return;
    const absolute = fileURLToPath(url);
    const path = relative(cwd, absolute).split(sep).join("/");
    if (isAbsolute(path)) return;
    validatePath(path);
    return path;
  } catch {
    return;
  }
}

export function locations(
  value: unknown,
  cwd: string,
  {
    acceptExternal,
    skipJdt = false,
  }: {
    acceptExternal?: (uri: string, range: Range) => boolean;
    skipJdt?: boolean;
  } = {},
) {
  const candidates = Array.isArray(value)
    ? value
    : value === null || value === undefined
      ? []
      : [value];
  const targets: Target[] = [];
  let externalCount = 0;
  let inspected = 0;
  for (const candidate of candidates) {
    if (inspected === MAX_RESULTS) break;
    const parsed = location.safeParse(candidate);
    if (skipJdt && parsed.data?.uri.startsWith("jdt:")) continue;
    inspected++;
    if (!parsed.success) continue;
    const path = worktreePathForUri(cwd, parsed.data.uri);
    if (path) targets.push({ path, range: parsed.data.range });
    else if (acceptExternal?.(parsed.data.uri, parsed.data.range))
      externalCount++;
  }
  return {
    targets,
    excluded: targets.length + externalCount < candidates.length,
  };
}

// Tab stops and literal defaults keep completion within the current text edit.
const inlineSnippet =
  /^(?:[^$\\]|\\[\\$}]|\$[0-9]+(?![0-9])|\$\{[0-9]+(?::[^$\\{}]*)?\})*$/;

export function completions(
  value: unknown,
  lines: readonly string[],
  position: Position,
  { snippets = false, tailwind = false } = {},
) {
  const list = completionList.safeParse(value).data;
  const entries = Array.isArray(value) ? value : (list?.items ?? []);
  const sharedRange = tailwind
    ? completionDefaults.safeParse(list?.itemDefaults).data?.editRange
    : undefined;
  const items: Completion[] = [];
  // Tailwind language-server sends its full catalog even for a typed prefix.
  const candidates = tailwind ? entries : entries.slice(0, MAX_RESULTS);
  for (const candidate of candidates) {
    const parsed = item.safeParse(candidate);
    if (!parsed.success || parsed.data.additionalTextEdits?.length) continue;
    const { label, detail, insertText, textEdit, textEditText, command } =
      parsed.data;
    const suggestAgain =
      tailwind && tailwindSuggestAgain.safeParse(command).success;
    if (command && !suggestAgain) continue;
    const replacement = textEdit?.range ?? sharedRange;
    let text =
      textEdit?.newText ??
      (sharedRange ? (textEditText ?? label) : (insertText ?? label));
    let range = replacement && alignedRange(lines, replacement);
    let prefixEnd = position.character;
    // Tailwind excludes a trailing important marker from the edit range.
    if (
      tailwind &&
      range?.end.line === position.line &&
      range.end.character === position.character - 1 &&
      lines[position.line][range.end.character] === "!"
    ) {
      prefixEnd = range.end.character;
      range = { ...range, end: position };
      if (!text.endsWith("!")) text += "!";
    }
    const snippet = parsed.data.insertTextFormat === 2;
    if (
      !label ||
      !text ||
      text.length > MAX_RESULT_TEXT_CHARS ||
      text.includes("\0")
    )
      continue;
    if (snippet && (!snippets || !inlineSnippet.test(text))) continue;
    if (
      replacement &&
      (!range ||
        range.start.line !== position.line ||
        range.end.line !== position.line ||
        range.start.character > position.character ||
        range.end.character < position.character)
    )
      continue;
    if (
      tailwind &&
      (!range ||
        !text.startsWith(
          lines[position.line].slice(range.start.character, prefixEnd),
        ))
    )
      continue;
    items.push({
      label: label.slice(0, MAX_RESULT_TEXT_CHARS),
      detail: detail?.slice(0, MAX_RESULT_TEXT_CHARS),
      text,
      range,
      ...(snippet && { snippet }),
      ...(suggestAgain && { suggestAgain }),
    });
    if (items.length === MAX_RESULTS) break;
  }
  return items;
}

export function hoverText(value: unknown) {
  const contents = hover.safeParse(value).data?.contents;
  const text = typeof contents === "string" ? contents : contents?.join("\n\n");
  return text?.slice(0, MAX_HOVER_CHARS);
}
