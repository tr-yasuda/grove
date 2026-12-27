import { z } from "zod";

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

type Navigation = z.infer<typeof navigation>;
type Identity = readonly [kind: string, name: string, occurrence: number];

export type StructureSymbol = {
  id: string;
  name: string;
  kind: string;
  isStatic: boolean;
  offset: number;
  spans: readonly z.infer<typeof span>[];
  nameSpan?: z.infer<typeof span>;
  children: readonly StructureSymbol[];
};

export function parseStructureTree(tree: unknown, textLength: number) {
  const source = navigation.parse(tree);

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
      const nameAndKind = JSON.stringify([node.kind, node.text]);
      const occurrence = occurrences.get(nameAndKind) ?? 0;
      occurrences.set(nameAndKind, occurrence + 1);
      const identity = [
        ...ancestors,
        [node.kind, node.text, occurrence] as const,
      ];
      return {
        id: JSON.stringify(identity),
        name: node.text,
        kind: node.kind,
        isStatic: node.kindModifiers?.split(",").includes("static") ?? false,
        spans: node.spans,
        nameSpan: node.nameSpan,
        offset: node.nameSpan?.start ?? start,
        children: convert(node.childItems ?? [], identity),
      };
    });
  }

  return convert(source.childItems ?? [], []);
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
    let current: StructureSymbol | undefined;
    let shortest = Infinity;
    for (const symbol of siblings) {
      for (const { start, length } of symbol.spans) {
        if (cursor >= start && cursor < start + length && length < shortest) {
          current = symbol;
          shortest = length;
        }
      }
    }
    if (!current) break;
    path.push(current);
    siblings = current.children;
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
