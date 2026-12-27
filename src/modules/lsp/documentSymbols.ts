import { z } from "zod";
import type { DocumentSymbol, Range } from "./contracts.ts";
import {
  alignedRange,
  comparePositions,
  languageServerRange,
  worktreePathForUri,
} from "./responses.ts";

export const documentSymbolKinds = Array.from(
  { length: 26 },
  (_, index) => index + 1,
);

// The IPC result and the tree renderer both traverse the server's hierarchy.
const MAX_SYMBOL_DEPTH = 64;
// Rendering repeats ancestor names in row IDs and labels, so the wire size alone cannot bound their size.
const MAX_SYMBOL_PATH_CODE_UNITS = 8 * 1024 * 1024;
const symbolFields = {
  name: z.string().refine((value) => value.trim() !== ""),
  kind: z.int().positive(),
};
const hierarchicalSymbol = z.object({
  ...symbolFields,
  range: languageServerRange,
  selectionRange: languageServerRange,
  children: z.array(z.unknown()).optional(),
  location: z.never().optional(),
});
const flatSymbol = z.object({
  ...symbolFields,
  location: z.object({ uri: z.string(), range: languageServerRange }),
  range: z.never().optional(),
  selectionRange: z.never().optional(),
  children: z.never().optional(),
});

export function parseDocumentSymbols(
  value: unknown,
  document: { cwd: string; path: string; lines: readonly string[] },
): DocumentSymbol[] | undefined {
  if (value === null) return [];
  if (!Array.isArray(value)) return;
  const { cwd, path, lines } = document;

  const first: unknown = value[0];
  if (first && typeof first === "object" && Object.hasOwn(first, "location")) {
    const symbols: DocumentSymbol[] = [];
    for (const node of value) {
      const parsed = flatSymbol.safeParse(node);
      if (!parsed.success) return;
      const { name, kind, location } = parsed.data;
      if (worktreePathForUri(cwd, location.uri) !== path) return;
      const range = alignedRange(lines, location.range);
      if (!range) return;
      symbols.push({ name, kind, range, children: [] });
    }
    return sourceOrder(symbols);
  }

  let remainingPathCodeUnits = MAX_SYMBOL_PATH_CODE_UNITS;
  function parseBranch(
    nodes: readonly unknown[],
    depth: number,
    parentPathCodeUnits: number,
  ): DocumentSymbol[] | undefined {
    if (nodes.length > 0 && depth > MAX_SYMBOL_DEPTH) return;
    const symbols: DocumentSymbol[] = [];
    for (const node of nodes) {
      const parsed = hierarchicalSymbol.safeParse(node);
      if (!parsed.success) return;
      const { name, kind, range, selectionRange, children } = parsed.data;
      const aligned = alignedRange(lines, range);
      const selection = alignedRange(lines, selectionRange);
      if (!aligned || !selection || !containsRange(aligned, selection)) return;
      const pathCodeUnits =
        parentPathCodeUnits + JSON.stringify([kind, name]).length;
      remainingPathCodeUnits -= pathCodeUnits;
      if (remainingPathCodeUnits < 0) return;
      const descendants = parseBranch(children ?? [], depth + 1, pathCodeUnits);
      if (!descendants) return;
      symbols.push({
        name,
        kind,
        range: aligned,
        selectionRange: selection,
        children: descendants,
      });
    }
    return sourceOrder(symbols);
  }
  return parseBranch(value, 1, 0);
}

function containsRange(outer: Range, inner: Range) {
  return (
    comparePositions(outer.start, inner.start) <= 0 &&
    comparePositions(inner.end, outer.end) <= 0
  );
}

function sourceOrder(symbols: DocumentSymbol[]) {
  return symbols.sort((left, right) =>
    comparePositions(left.range.start, right.range.start),
  );
}
