import { Composer, Parser } from "yaml";
import {
  MAX_YAML_ANCHOR_AND_ALIAS_TOKENS,
  readYamlSymbols,
} from "./yamlSymbols.ts";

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

export function readYamlAnchors(text: string): YamlAnchorIndex {
  const tokens = [...new Parser().parse(text)];
  const documentTokens = tokens.filter((token) => token.type === "document");
  const anchors: YamlAnchor[] = [];
  const unresolved: YamlOccurrence[] = [];
  const invalidDocuments: number[] = [];
  let document = 0;
  let remainingSymbols = MAX_YAML_ANCHOR_AND_ALIAS_TOKENS;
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
    // A partial index could mark an anchor unused even though its aliases occur after the cutoff.
    const symbols = readYamlSymbols(cstDocument, remainingSymbols);
    if (!symbols) return { kind: "limit" };
    remainingSymbols -= symbols.length;

    const precedingAnchors = new Map<string, YamlAnchor>();
    for (const token of symbols) {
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
