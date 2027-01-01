import { CST } from "yaml";

export const MAX_YAML_ANCHOR_AND_ALIAS_TOKENS = 10_000;

export function readYamlSymbols(document: CST.Document, remaining: number) {
  const symbols: (CST.SourceToken | CST.FlowScalar)[] = [];
  CST.visit(document, ({ start, key, sep, value }) => {
    for (const token of [...start, key, ...(sep ?? []), value]) {
      if (token?.type !== "anchor" && token?.type !== "alias") continue;
      symbols.push(token);
      if (symbols.length > remaining) return CST.visit.BREAK;
    }
  });
  if (symbols.length > remaining) return;
  // A map item's value properties may be visited before its nested key.
  return symbols.sort((left, right) => left.offset - right.offset);
}
