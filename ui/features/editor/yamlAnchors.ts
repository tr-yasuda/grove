import { Composer, CST, Parser } from "yaml";

export type YamlOccurrence = {
  name: string;
  start: number;
  end: number;
  document: number;
};
export type YamlAnchor = YamlOccurrence & { references: YamlOccurrence[] };
export type YamlAnchorIndex =
  | {
      kind: "ready";
      anchors: YamlAnchor[];
      unresolved: YamlOccurrence[];
      invalidDocuments: number[];
    }
  | { kind: "limit" };

// Cap the worker response. A partial index could mark an anchor unused
// even though its aliases occur after the cutoff.
const MAX_YAML_ANCHOR_AND_ALIAS_TOKENS = 10_000;

export function readYamlAnchors(text: string): YamlAnchorIndex {
  const tokens = [...new Parser().parse(text)];
  const documentTokens = tokens.filter((token) => token.type === "document");
  const anchors: YamlAnchor[] = [];
  const unresolved: YamlOccurrence[] = [];
  const invalidDocuments: number[] = [];
  let document = 0;
  let symbolCount = 0;
  // 重複キーは既存の構文診断で報告する。ここでも検査すると大きなマップの全キーを二重ループで比較してしまう。
  const documents = new Composer({
    prettyErrors: false,
    uniqueKeys: false,
  }).compose(tokens, true, text.length);
  for (const parsedDocument of documents) {
    document++;
    if (parsedDocument.errors.length > 0) {
      invalidDocuments.push(document);
      continue;
    }
    const cstDocument = documentTokens[document - 1];
    if (!cstDocument) continue;
    const symbols: (CST.SourceToken | CST.FlowScalar)[] = [];
    CST.visit(cstDocument, ({ start, key, sep, value }) => {
      for (const token of [...start, key, ...(sep ?? []), value]) {
        if (token?.type !== "anchor" && token?.type !== "alias") continue;
        if (++symbolCount > MAX_YAML_ANCHOR_AND_ALIAS_TOKENS)
          return CST.visit.BREAK;
        symbols.push(token);
      }
    });
    if (symbolCount > MAX_YAML_ANCHOR_AND_ALIAS_TOKENS)
      return { kind: "limit" };

    // A mapping item's value properties may be visited before its nested key.
    // Resolve in source order so a later definition cannot capture that key's aliases.
    const precedingAnchors = new Map<string, YamlAnchor>();
    for (const token of symbols.sort(
      (left, right) => left.offset - right.offset,
    )) {
      const name = token.source.slice(1);
      const occurrence = {
        name,
        start: token.offset,
        end: token.offset + token.source.length,
        document,
      };
      if (token.type === "anchor") {
        const anchor: YamlAnchor = { ...occurrence, references: [] };
        precedingAnchors.set(name, anchor);
        anchors.push(anchor);
      } else {
        const anchor = precedingAnchors.get(name);
        if (anchor) anchor.references.push(occurrence);
        else unresolved.push(occurrence);
      }
    }
  }

  return { kind: "ready", anchors, unresolved, invalidDocuments };
}
