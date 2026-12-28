import { z } from "zod";
import type {
  DocumentSymbol,
  Position,
  Range,
} from "../../../src/modules/lsp/contracts.ts";
import { mergeJsxStructure } from "./mergeJsxStructure.ts";
import {
  JsxStructureLimit,
  MAX_JSX_STRUCTURE_DEPTH,
  MAX_JSX_STRUCTURE_PATH_CODE_UNITS,
} from "./jsxStructureLimits.ts";

const offset = z.number().int().nonnegative();
const span = z.object({ start: offset, length: offset });
const navigation = z.object({
  text: z.string(),
  kind: z.string(),
  kindModifiers: z.string().optional(),
  spans: z.array(span).nonempty(),
  nameSpan: span.optional(),
  get childItems() {
    return z.array(navigation).optional();
  },
});

export type Navigation = z.infer<typeof navigation>;
type Identity = readonly [kind: string, name: string, occurrence: number];

export type StructureSymbol = {
  id: string;
  name: string;
  kind: string;
  isStatic: boolean;
  offset: number;
  previewLength: number;
  spans: readonly z.infer<typeof span>[];
  nameSpan?: z.infer<typeof span>;
  selectionSpan?: z.infer<typeof span>;
  children: readonly StructureSymbol[];
};

function identify(
  ancestors: readonly Identity[],
  occurrences: Map<string, number>,
  kind: string,
  name: string,
): Identity[] {
  const key = JSON.stringify([kind, name]);
  const occurrence = occurrences.get(key) ?? 0;
  occurrences.set(key, occurrence + 1);
  return [...ancestors, [kind, name, occurrence]];
}

export function parseStructureTree(
  tree: unknown,
  textLength: number,
  jsx: unknown = [],
) {
  const source = navigation.parse(tree);
  const jsxNodes = z.array(navigation).parse(jsx);
  let remaining = MAX_JSX_STRUCTURE_PATH_CODE_UNITS;

  function convert(
    nodes: readonly Navigation[],
    ancestors: readonly Identity[],
  ): StructureSymbol[] {
    const occurrences = new Map<string, number>();
    const ordered = nodes
      .map((node) => {
        const start = node.spans.reduce(
          (earliest, current) => Math.min(earliest, current.start),
          textLength,
        );
        return { node, start };
      })
      .sort((left, right) => left.start - right.start);

    return ordered.map(({ node, start }) => {
      if (
        node.spans.some((range) => range.start + range.length > textLength) ||
        (node.nameSpan &&
          node.nameSpan.start + node.nameSpan.length > textLength)
      )
        throw Error("Navigation span exceeds the current buffer");
      const identity = identify(ancestors, occurrences, node.kind, node.text);
      const id = JSON.stringify(identity);
      if (jsxNodes.length) {
        remaining -= id.length;
        if (identity.length > MAX_JSX_STRUCTURE_DEPTH || remaining < 0)
          throw new JsxStructureLimit();
      }
      return {
        id,
        name: node.text,
        kind: node.kind,
        isStatic: node.kindModifiers?.split(",").includes("static") ?? false,
        spans: node.spans,
        nameSpan: node.nameSpan,
        offset: node.nameSpan?.start ?? start,
        previewLength: node.nameSpan?.length ?? 0,
        children: convert(node.childItems ?? [], identity),
      };
    });
  }

  return convert(mergeJsxStructure(source.childItems ?? [], jsxNodes), []);
}

export function structureFromDocumentSymbols(
  symbols: readonly DocumentSymbol[],
  getOffset: (position: Position) => number,
) {
  function spanOf(range: Range) {
    const start = getOffset(range.start);
    return { start, length: getOffset(range.end) - start };
  }

  function convert(
    nodes: readonly DocumentSymbol[],
    ancestors: readonly Identity[],
  ): StructureSymbol[] {
    const occurrences = new Map<string, number>();
    return nodes.map((node) => {
      const kind = String(node.kind);
      const identity = identify(ancestors, occurrences, kind, node.name);
      const span = spanOf(node.range);
      const selection = node.selectionRange;
      return {
        id: JSON.stringify(identity),
        name: node.name,
        kind,
        isStatic: false,
        spans: [span],
        selectionSpan: selection && spanOf(selection),
        offset: selection ? getOffset(selection.start) : span.start,
        previewLength:
          selection && selection.start.line === selection.end.line
            ? Math.min(
                node.name.length,
                selection.end.character - selection.start.character,
              )
            : 0,
        children: convert(node.children, identity),
      };
    });
  }
  return convert(symbols, []);
}

export function currentStructurePath(
  symbols: readonly StructureSymbol[],
  cursor: number,
): readonly StructureSymbol[] {
  const path: StructureSymbol[] = [];
  let siblings = symbols;
  while (siblings.length) {
    const named = siblings.find(
      ({ nameSpan }) =>
        nameSpan &&
        cursor >= nameSpan.start &&
        cursor < nameSpan.start + nameSpan.length,
    );
    if (named) {
      path.push(named);
      break;
    }
    let selected: StructureSymbol | undefined;
    let current: StructureSymbol | undefined;
    let shortest = Infinity;
    for (const symbol of siblings) {
      const selection = symbol.selectionSpan;
      if (
        selection &&
        cursor >= selection.start &&
        cursor < selection.start + selection.length &&
        selection.length < (selected?.selectionSpan?.length ?? Infinity)
      )
        selected = symbol;
      for (const { start, length } of symbol.spans) {
        if (cursor >= start && cursor < start + length && length < shortest) {
          current = symbol;
          shortest = length;
        }
      }
    }
    const match = selected ?? current;
    if (!match) break;
    path.push(match);
    siblings = match.children;
  }
  return path;
}

export function filterStructureTree(
  symbols: readonly StructureSymbol[],
  query: string,
): readonly StructureSymbol[] {
  const name = query.trim().toLowerCase();
  if (!name) return symbols;

  function matchingBranches(
    branches: readonly StructureSymbol[],
  ): StructureSymbol[] {
    return branches.flatMap((symbol) => {
      const children = matchingBranches(symbol.children);
      return children.length || symbol.name.toLowerCase().includes(name)
        ? [{ ...symbol, children }]
        : [];
    });
  }
  return matchingBranches(symbols);
}
