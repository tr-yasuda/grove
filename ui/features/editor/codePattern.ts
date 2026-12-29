import {
  parse,
  parseExpression,
  type ParseError,
  type ParserOptions,
  type ParserPlugin,
} from "@babel/parser";
import {
  MAX_CODE_PATTERN_QUERY_CODE_UNITS,
  MAX_CODE_PATTERN_RESULTS,
  MAX_CODE_PATTERN_SOURCE_CODE_UNITS,
  type CodePatternMatch,
  type CodePatternQuery,
  type CodePatternResult,
} from "./codePatternQuery.ts";

const MAX_CODE_PATTERN_PREVIEW_CODE_UNITS = 160;
const placeholderIdentifier =
  /^\$[_\p{ID_Start}][\p{ID_Continue}\u200c\u200d]*\$$/u;

type SyntaxObject = Record<string, unknown>;
type SyntaxNode = SyntaxObject & { type: string; start: number; end: number };

const parserMetadata = new Set([
  "start",
  "end",
  "loc",
  "extra",
  "comments",
  "errors",
]);

function isObject(value: unknown): value is SyntaxObject {
  return typeof value === "object" && value !== null;
}

function isNode(value: unknown): value is SyntaxNode {
  return (
    isObject(value) &&
    typeof value.type === "string" &&
    typeof value.start === "number" &&
    typeof value.end === "number"
  );
}

function syntaxFields(node: SyntaxObject) {
  return Object.entries(node).filter(([key]) => !parserMetadata.has(key));
}

function identifierName(value: unknown) {
  if (
    !isObject(value) ||
    (value.type !== "Identifier" && value.type !== "JSXIdentifier")
  )
    return undefined;
  return typeof value.name === "string" ? value.name : undefined;
}

function placeholderName(value: SyntaxObject) {
  const name = identifierName(
    value.type === "TSTypeReference" && value.typeParameters === undefined
      ? value.typeName
      : value,
  );
  return name && placeholderIdentifier.test(name) ? name : undefined;
}

function sameSyntax(
  pattern: unknown,
  source: unknown,
  captures?: Map<string, string | SyntaxNode>,
): boolean {
  const pairs: [unknown, unknown][] = [[pattern, source]];
  while (pairs.length) {
    const [example, candidate] = pairs.pop()!;
    if (example === candidate) continue;
    if (
      !isObject(example) ||
      !isObject(candidate) ||
      Array.isArray(example) !== Array.isArray(candidate)
    )
      return false;

    const fields = syntaxFields(example);
    const candidateFields = syntaxFields(candidate);
    const placeholder = placeholderName(example);
    if (captures && placeholder) {
      if (!isNode(candidate)) return false;
      const qualifiers = fields.filter(
        ([key]) => key !== "type" && key !== "name" && key !== "typeName",
      );
      if (qualifiers.length) {
        if (
          example.type !== candidate.type ||
          fields.length !== candidateFields.length
        )
          return false;
        for (const [key, value] of qualifiers)
          pairs.push([value, candidate[key]]);
      }
      if (placeholder !== "$_$") {
        const binding = identifierName(candidate) ?? candidate;
        const previous = captures.get(placeholder);
        if (previous === undefined) captures.set(placeholder, binding);
        else if (!sameSyntax(previous, binding)) return false;
      }
      continue;
    }

    if (fields.length !== candidateFields.length) return false;
    for (const [key, value] of fields) {
      if (!Object.hasOwn(candidate, key)) return false;
      pairs.push([value, candidate[key]]);
    }
  }
  return true;
}

function syntaxChildren(node: SyntaxNode) {
  const children: SyntaxNode[] = [];
  for (const [, value] of syntaxFields(node)) {
    for (const child of Array.isArray(value) ? value : [value]) {
      if (isNode(child)) children.push(child);
    }
  }
  return children.sort(
    (left, right) => right.start - left.start || left.end - right.end,
  );
}

type SyntaxParserOptions = ParserOptions & { plugins: ParserPlugin[] };

// A fragment can omit its enclosing loop or private-field declaration.
const fragmentContextErrors = new Set([
  "IllegalBreakContinue",
  "InvalidPrivateFieldResolution",
]);

function parseWithDecorators<Result extends { errors: ParseError[] | null }>(
  text: string,
  parser: (input: string, options: ParserOptions) => Result,
  options: SyntaxParserOptions,
): Result | undefined {
  function attempt(decoratorSyntax: ParserPlugin) {
    try {
      const result = parser(text, {
        ...options,
        plugins: [...options.plugins, decoratorSyntax],
      });
      if (
        result.errors?.some(
          ({ reasonCode }) => !fragmentContextErrors.has(reasonCode),
        )
      )
        return undefined;
      return result;
    } catch {
      return undefined;
    }
  }

  // Babel's decorator modes are exclusive. TypeScript parameter decorators
  // require the legacy mode; decorators after export require the current mode.
  return (
    attempt("decorators-legacy") ??
    (text.includes("@") ? attempt("decorators") : undefined)
  );
}

function expressionPattern(pattern: string, options: SyntaxParserOptions) {
  return parseWithDecorators(pattern, parseExpression, options);
}

function parseFragments(
  pattern: string,
  options: SyntaxParserOptions,
): unknown[] {
  const fragmentOptions = {
    ...options,
    sourceType: "unambiguous" as const,
    allowAwaitOutsideFunction: true,
    allowNewTargetOutsideFunction: true,
    allowReturnOutsideFunction: true,
    allowSuperOutsideMethod: true,
    allowUndeclaredExports: true,
    allowYieldOutsideFunction: true,
    errorRecovery: true,
  };
  const program = parseWithDecorators(pattern, parse, fragmentOptions)?.program;
  if (!program) return [expressionPattern(pattern, fragmentOptions)];
  if (
    program.interpreter ||
    program.body.length + program.directives.length !== 1
  )
    return [];

  const [statement] = program.body;
  if (statement?.type === "ExpressionStatement") return [statement.expression];
  if (statement?.type === "BlockStatement")
    return [statement, expressionPattern(pattern, fragmentOptions)];
  if (statement) return [statement];
  const [directive] = program.directives;
  return [
    directive,
    expressionPattern(
      pattern.slice(directive.value.start!, directive.value.end!),
      fragmentOptions,
    ),
  ];
}

export function findCodePattern(query: CodePatternQuery): CodePatternResult {
  if (query.pattern.length > MAX_CODE_PATTERN_QUERY_CODE_UNITS)
    return { error: "pattern-limit" };
  if (query.text.length > MAX_CODE_PATTERN_SOURCE_CODE_UNITS)
    return { error: "source-limit" };

  const path = query.path.toLowerCase();
  const plugins: ParserPlugin[] = [];
  if (query.language === "typescript")
    plugins.push(["typescript", { dts: /\.d\.[cm]?ts$/.test(path) }]);
  if (query.language === "javascript" || path.endsWith(".tsx"))
    plugins.push("jsx");
  const options: SyntaxParserOptions = {
    sourceType: path.endsWith(".cjs")
      ? "commonjs"
      : /\.m[jt]s$/.test(path)
        ? "module"
        : "unambiguous",
    attachComment: false,
    plugins,
  };

  const patterns = parseFragments(query.pattern, options)
    .filter(isNode)
    .map((node) => ({
      node,
      anyRoot: placeholderName(node) !== undefined,
    }));
  if (!patterns.length) return { error: "pattern" };

  const source = parseWithDecorators(query.text, parse, options)?.program;
  if (!isNode(source)) return { error: "source" };
  const nodes = syntaxChildren(source);
  const matches: CodePatternMatch[] = [];
  const shownRanges = new Set<string>();
  while (nodes.length) {
    const node = nodes.pop()!;
    if (
      patterns.some(
        ({ node: example, anyRoot }) =>
          (anyRoot || node.type === example.type) &&
          sameSyntax(example, node, new Map()),
      )
    ) {
      const range = `${node.start}:${node.end}`;
      if (!shownRanges.has(range)) {
        if (matches.length === MAX_CODE_PATTERN_RESULTS)
          return { matches, limited: true };
        shownRanges.add(range);
        const preview = query.text.slice(
          node.start,
          Math.min(node.end, node.start + MAX_CODE_PATTERN_PREVIEW_CODE_UNITS),
        );
        matches.push({
          offset: node.start,
          preview:
            node.end - node.start > MAX_CODE_PATTERN_PREVIEW_CODE_UNITS
              ? preview.replace(/\p{Surrogate}$/u, "") + "…"
              : preview,
        });
      }
    }
    for (const child of syntaxChildren(node)) nodes.push(child);
  }
  return { matches, limited: false };
}
