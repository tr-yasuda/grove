import {
  find,
  ident,
  lexer,
  parse,
  tokenize,
  TokenStream,
  tokenTypes,
  walk,
  type Atrule,
  type CssNode,
  type ParseOptions,
} from "css-tree";

const MAX_DECLARATIONS = 100;
const MAX_PREVIEW_CODE_UNITS = 140;
// Media Queries の文法は、この5語をメディア型に使うことを禁じている。
const RESERVED_MEDIA_TYPES = new Set(["only", "not", "and", "or", "layer"]);

function queryAt(prelude: string, cursor: number) {
  const tokens = new TokenStream(prelude, tokenize);
  let start = 0;
  let end = prelude.length;
  while (!tokens.eof) {
    const { tokenType, tokenIndex, tokenStart, tokenEnd } = tokens;
    if (tokenType === tokenTypes.Comma) {
      if (tokenStart >= cursor) {
        end = tokenStart;
        break;
      }
      start = tokenEnd;
    }
    if (tokens.isBlockOpenerTokenType(tokenType)) {
      const pair = tokens.getBlockTokenPairIndex(tokenIndex);
      if (pair === -1) break;
      tokens.skip(pair - tokenIndex + 1);
    } else {
      tokens.next();
    }
  }
  return { source: prelude.slice(start, end), offset: cursor - start };
}

function parseQuery(source: string, options: ParseOptions) {
  try {
    return parse(source, options);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
}

function hasReservedMediaType(node: CssNode) {
  return (
    node.type === "MediaQuery" &&
    node.mediaType !== null &&
    RESERVED_MEDIA_TYPES.has(ident.decode(node.mediaType).toLowerCase())
  );
}

function referenceName(rule: Atrule, cursor: number) {
  const prelude = rule.prelude;
  if (prelude?.type !== "Raw" || !prelude.loc) return;
  const preludeOffset = cursor - prelude.loc.start.offset;
  if (preludeOffset < 0 || preludeOffset >= prelude.value.length) return;

  const { source, offset } = queryAt(prelude.value, preludeOffset);
  let selected: string | undefined;
  const query = parseQuery(source, {
    context: "mediaQuery",
    positions: true,
    onToken(type, start, end) {
      if (type === tokenTypes.Ident && start <= offset && offset < end)
        selected = source.slice(start, end);
    },
  });
  if (!query || selected === undefined || hasReservedMediaType(query)) return;
  const name = ident.decode(selected);
  if (!name.startsWith("--")) return;
  // CSS Tree は閉じていない括弧を構文木に補うことがある。
  if (!lexer.matchType("media-query", source).matched) return;
  // CSS Tree の構文木では general-enclosed の中にも Feature が現れる。
  const match = lexer.matchType("media-query", query);
  if (!match.matched) return;
  const feature = find(
    query,
    (node) =>
      node.type === "Feature" &&
      node.kind === "media" &&
      node.value === null &&
      node.name === selected &&
      !!node.loc &&
      node.loc.start.offset < offset &&
      offset < node.loc.end.offset &&
      match.isType(node, "media-feature"),
  );
  if (feature) return name;
}

function hasDeclarationValue(tokens: TokenStream) {
  tokens.skipSC();
  const value = tokens.source.slice(tokens.tokenStart);
  const list = parseQuery(value, { context: "mediaQueryList" });
  return (
    !!list &&
    !find(list, hasReservedMediaType) &&
    !!lexer.matchType("media-query-list", value).matched
  );
}

export type CustomMediaDeclaration = {
  offset: number;
  nameLength: number;
  preview: string;
};

export function findCustomMediaDeclarations(source: string, cursor: number) {
  const stylesheet = parse(source, {
    positions: true,
    // CSS Tree はエスケープされた @media をメディアクエリとして構文解析しない。
    parseAtrulePrelude: false,
    parseRulePrelude: false,
    parseValue: false,
  });
  let name: string | undefined;
  walk(stylesheet, (node) => {
    if (
      node.type !== "Atrule" ||
      ident.decode(node.name).toLowerCase() !== "media"
    )
      return;
    const found = referenceName(node, cursor);
    if (found === undefined) return;
    name = found;
    return walk.break;
  });
  if (name === undefined) return;

  const declarations: CustomMediaDeclaration[] = [];
  let truncated = false;
  walk(stylesheet, (node) => {
    if (
      node.type !== "Atrule" ||
      ident.decode(node.name).toLowerCase() !== "custom-media" ||
      node.block ||
      node.prelude?.type !== "Raw" ||
      !node.prelude.loc ||
      !node.loc
    )
      return;
    const { value, loc } = node.prelude;
    const tokens = new TokenStream(value, tokenize);
    tokens.skipSC();
    const { tokenType, tokenStart, tokenEnd } = tokens;
    if (
      tokenType !== tokenTypes.Ident ||
      ident.decode(value.slice(tokenStart, tokenEnd)) !== name
    )
      return;
    tokens.next();
    if (!hasDeclarationValue(tokens)) return;
    if (declarations.length === MAX_DECLARATIONS) {
      truncated = true;
      return walk.break;
    }
    const { start, end } = node.loc;
    const previewEnd = Math.min(
      end.offset,
      start.offset + MAX_PREVIEW_CODE_UNITS,
    );
    declarations.push({
      offset: loc.start.offset + tokenStart,
      nameLength: tokenEnd - tokenStart,
      preview:
        source.slice(start.offset, previewEnd) +
        (previewEnd < end.offset ? "…" : ""),
    });
  });
  return { declarations, truncated };
}
