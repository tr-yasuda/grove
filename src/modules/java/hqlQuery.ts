const identifier = /^[\p{L}_$][\p{L}\p{M}\p{N}_$]*$/u;
const clauses = new Set(["where", "having", "select", "offset", "limit"]);
const unsupported = new Set(["join", "union", "intersect", "except", "with"]);
const functionsUsingFrom = new Set(["extract", "trim", "substring", "overlay"]);

function hqlTokens(query: string): string[] | undefined {
  const lexer =
    /(?<skip>\s+|\/\*[^]*?\*\/)|(?<literal>'(?:[^']|'')*'|"(?:\\[^]|[^"\\])*")|[\p{L}_$][\p{L}\p{M}\p{N}_$]*|[^"'`]/uy;
  const tokens: string[] = [];
  while (lexer.lastIndex < query.length) {
    const offset = lexer.lastIndex;
    const match = lexer.exec(query);
    if (!match) return undefined;
    if (match.groups?.skip) continue;
    const token = match[0];
    if (
      token === ";" ||
      (token === "/" && "*/".includes(query[offset + 1] ?? " ")) ||
      (token === "-" && query[offset + 1] === "-")
    )
      return undefined;
    tokens.push(match.groups?.literal ? "''" : token);
  }
  return tokens;
}

export function singleRootHql(query: string) {
  const tokens = hqlTokens(query);
  const first = tokens?.[0]?.toLowerCase();
  if (!tokens || (first !== "select" && first !== "from")) return undefined;

  let root: ReturnType<typeof parseRoot>;
  const expressions: number[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === "(") expressions.push(index);
    if (token === ")" && expressions.pop() === undefined) return undefined;
    if (
      tokens[index - 1] === "." ||
      tokens[index - 1] === ":" ||
      tokens[index + 1] === "."
    )
      continue;
    const keyword = token.toLowerCase();
    if (unsupported.has(keyword)) return undefined;
    const expression = expressions.at(-1);
    if (expression !== undefined && keyword === "select") return undefined;
    if (keyword !== "from" || isDistinctFrom(tokens, index)) continue;
    if (expression !== undefined) {
      if (
        index > expression + 1 &&
        functionsUsingFrom.has(tokens[expression - 1]?.toLowerCase())
      )
        continue;
      return undefined;
    }
    if (root) return undefined;
    root = parseRoot(tokens, index + 1);
    if (!root) return undefined;
    index = root.suffix - 1;
  }
  if (!root || expressions.length) return undefined;
  const { entity, alias } = root;

  const attributes = new Set<string>();
  if (alias) {
    for (const [index, token] of tokens.entries()) {
      if (
        token !== alias ||
        tokens[index + 1] !== "." ||
        tokens[index - 1] === "." ||
        tokens[index - 1] === ":" ||
        [".", "(", "["].includes(tokens[index + 3]) ||
        !isIdentifier(tokens[index + 2])
      )
        continue;
      attributes.add(tokens[index + 2]);
    }
  }
  return { entity, attributes };
}

function parseRoot(tokens: string[], index: number) {
  const entity = tokens[index++];
  if (!isIdentifier(entity)) return undefined;
  const explicitAlias = tokens[index]?.toLowerCase() === "as";
  if (explicitAlias) index++;
  const next = tokens[index];
  // 「where limit > 0」の limit は属性でもあるため、句の名前が続くだけでは別名と確定できない。
  const qualifiedAfterClause =
    startsClause(tokens, index + 1) &&
    tokens[index + 2] === next &&
    tokens[index + 3] === ".";
  const alias =
    isIdentifier(next) &&
    (explicitAlias || !startsClause(tokens, index) || qualifiedAfterClause)
      ? next
      : undefined;
  if (explicitAlias && !alias) return undefined;
  const suffix = index + (alias ? 1 : 0);
  if (tokens[suffix] !== undefined && !startsClause(tokens, suffix))
    return undefined;
  return { entity, alias, suffix };
}

function startsClause(tokens: string[], index: number) {
  const keyword = tokens[index]?.toLowerCase();
  const next = tokens[index + 1]?.toLowerCase();
  if (!keyword || next === ".") return false;
  if (keyword === "order" || keyword === "group") return next === "by";
  if (keyword === "fetch") return next === "first" || next === "next";
  return clauses.has(keyword);
}

function isDistinctFrom(tokens: string[], index: number) {
  if (tokens[index - 1]?.toLowerCase() !== "distinct") return false;
  const previous = tokens[index - 2]?.toLowerCase();
  return (
    previous === "is" ||
    (previous === "not" && tokens[index - 3]?.toLowerCase() === "is")
  );
}

function isIdentifier(token: string | undefined): token is string {
  return token !== undefined && identifier.test(token);
}
