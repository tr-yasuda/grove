import { Composer, CST, Parser } from "yaml";
import { MAX_YAML_COMPLETION_CODE_UNITS } from "./yamlAliasLimit.ts";
import {
  MAX_YAML_ANCHOR_AND_ALIAS_TOKENS,
  readYamlSymbols,
} from "./yamlSymbols.ts";

export type YamlAliasCompletionRequest = { text: string; cursor: number };
export type YamlAliasCompletion = {
  start: number;
  end: number;
  names: { name: string; offset: number }[];
};

const invalidNameCharacter =
  /[^!-~\u00a0-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]|[[\]{},\ufeff]/u;

// YAML 1.2.2 §7.4.2 と §8.2.2 の上限をパーサーと同じ UTF-16 単位で扱う。
const maxImplicitKeyCodeUnits = 1024;

function maxAliasNameCodeUnits(document: CST.Document, alias: CST.FlowScalar) {
  const aliasEnd = alias.offset + alias.source.length;
  let limit = Infinity;
  CST.visit(document, ({ start, key, sep }, path) => {
    if (!key || key.offset > alias.offset) return;
    const separator = sep?.find((token) => token.type === "map-value-ind");
    if (!separator || separator.offset < aliasEnd) return;
    if (start.some((token) => token.type === "explicit-key-ind")) return;
    const collection = CST.visit.parentCollection(document, path);
    const limitedKey =
      collection.type === "block-map" ||
      (collection.type === "flow-collection" &&
        collection.start.type === "flow-seq-start");
    if (!limitedKey) return;
    const keyStart =
      start.find((token) => token.type === "anchor" || token.type === "tag")
        ?.offset ?? key.offset;
    const otherKeyCodeUnits =
      separator.offset - keyStart - (alias.source.length - 1);
    limit = Math.min(limit, maxImplicitKeyCodeUnits - otherKeyCodeUnits);
  });
  return limit;
}

export function completeYamlAlias({
  text,
  cursor,
}: YamlAliasCompletionRequest): YamlAliasCompletion | undefined {
  if (text.length > MAX_YAML_COMPLETION_CODE_UNITS) return;

  // 1.1 の改行で文書の区切りやバージョン指定そのものが隠れるため、解析前に除く。
  if (/[\u0085\u2028\u2029]/u.test(text)) return;
  const tokens = [...new Parser().parse(text)];
  let remainingSymbols = MAX_YAML_ANCHOR_AND_ALIAS_TOKENS;
  let documentIndex = -1;
  let target:
    | { documentIndex: number; completion: YamlAliasCompletion }
    | undefined;
  for (const document of tokens) {
    if (document.type !== "document") continue;
    documentIndex++;
    const symbols = readYamlSymbols(document, remainingSymbols);
    if (!symbols) return;
    remainingSymbols -= symbols.length;
    if (target) continue;

    const alias = symbols.find(
      (token) =>
        token.type === "alias" &&
        token.offset < cursor &&
        cursor <= token.offset + token.source.length,
    );
    if (alias?.type !== "alias") continue;
    if (invalidNameCharacter.test(alias.source.slice(1))) return;

    const maxNameCodeUnits = maxAliasNameCodeUnits(document, alias);
    const names = new Map<string, number>();
    for (const token of symbols) {
      if (token === alias) break;
      if (token.type !== "anchor") continue;
      const name = token.source.slice(1);
      if (
        name &&
        name.length <= maxNameCodeUnits &&
        !invalidNameCharacter.test(name)
      )
        names.set(name, token.offset);
    }
    if (!names.size) return;
    target = {
      documentIndex,
      completion: {
        start: alias.offset + 1,
        end: alias.offset + alias.source.length,
        names: Array.from(names, ([name, offset]) => ({ name, offset })).sort(
          (left, right) => right.offset - left.offset,
        ),
      },
    };
  }
  if (!target) return;

  const { start, end } = target.completion;
  const documents = new Composer({
    prettyErrors: false,
    uniqueKeys: false,
  }).compose(tokens, true, text.length);
  let index = 0;
  for (const document of documents) {
    if (index++ !== target.documentIndex) continue;
    // 閉じ括弧の不足と、名前の入力前の * は、この補完で使う位置を失わせない。
    // MISSING_CHAR はほかの区切り文字の不足にも使われるため、診断文も照合する。
    const broken = document.errors.some(({ code, pos, message }) => {
      if (code === "BAD_ALIAS" && start === end && pos[0] === start - 1)
        return false;
      return !(
        (code === "BAD_INDENT" || code === "MISSING_CHAR") &&
        pos[0] >= end &&
        /^Flow (map|sequence) (must end|in block collection must be sufficiently indented and end) with a [}\]]$/.test(
          message,
        )
      );
    });
    if (!broken) return target.completion;
    return;
  }
}
