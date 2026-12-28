import { parse, type ParserOptions, type ParserPlugin } from "@babel/parser";

export type SurroundMode = "if" | "finally";
const MAX_SOURCE_CODE_UNITS = 131_072;
const MAX_INPUT_CODE_UNITS = 8192;

type TextSpan = { start: number; end: number };
type SyntaxNode = TextSpan & { type: string };

function textSpan(value: unknown): value is TextSpan {
  return (
    typeof value === "object" &&
    value !== null &&
    "start" in value &&
    typeof value.start === "number" &&
    "end" in value &&
    typeof value.end === "number"
  );
}

function syntaxNode(value: unknown): value is SyntaxNode {
  return textSpan(value) && "type" in value && typeof value.type === "string";
}

const STATEMENT_BODY_TYPES = new Set([
  "Program",
  "BlockStatement",
  "StaticBlock",
  "TSModuleBlock",
]);

function selectedStatements(root: unknown, start: number, end: number) {
  if (!syntaxNode(root)) return;
  const pending = [root];
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (node.start > start || node.end < end) continue;
    for (const [key, value] of Object.entries(node)) {
      if (!Array.isArray(value)) {
        if (syntaxNode(value)) pending.push(value);
        continue;
      }
      const children = value.filter(syntaxNode);
      const statementList =
        (key === "body" && STATEMENT_BODY_TYPES.has(node.type)) ||
        (key === "consequent" && node.type === "SwitchCase");
      if (statementList) {
        const first = children.findIndex((child) => child.start === start);
        const last = children.findIndex((child) => child.end === end);
        if (first !== -1 && last >= first)
          return children.slice(first, last + 1);
      }
      for (const child of children) pending.push(child);
    }
  }
}

const NEXT_STATEMENT_DIRECTIVE =
  /@ts-(?:expect-error|ignore)\b|eslint-disable-next-line\b|prettier-ignore(?![-\w])/;
const FILE_DIRECTIVE =
  /\B@(?:ts-(?:check|nocheck)|jsx(?:Runtime|ImportSource|Frag)?)\b|^\/\/\/\s*<(?:reference|amd-module|amd-dependency)\b/;

function selectedCodeSpan(
  source: string,
  tokens: readonly unknown[],
  start: number,
  end: number,
) {
  let first: TextSpan | undefined;
  let last: TextSpan | undefined;
  let precedingDirective = false;
  let trailingDirective = false;
  for (const token of tokens) {
    if (!textSpan(token)) continue;
    if (token.start >= end) break;
    const comment =
      "type" in token &&
      (token.type === "CommentLine" || token.type === "CommentBlock");
    const directive = comment ? source.slice(token.start, token.end) : "";
    if (token.end <= start) {
      precedingDirective =
        comment &&
        (precedingDirective || NEXT_STATEMENT_DIRECTIVE.test(directive));
      continue;
    }
    if (token.start < start || token.end > end) return;
    if (comment) {
      if (FILE_DIRECTIVE.test(directive))
        return { kind: "fileDirective" } as const;
      trailingDirective ||= NEXT_STATEMENT_DIRECTIVE.test(directive);
      continue;
    }
    trailingDirective = false;
    first ??= token;
    last = token;
  }
  if (precedingDirective) return { kind: "directive" } as const;
  if (trailingDirective) return { kind: "trailingDirective" } as const;
  if (first && last)
    return { kind: "ready", start: first.start, end: last.end } as const;
}

function movesDeclaration(statement: SyntaxNode) {
  // A labeled function can introduce a binding in the surrounding function in sloppy JavaScript.
  while (
    statement.type === "LabeledStatement" &&
    "body" in statement &&
    syntaxNode(statement.body)
  )
    statement = statement.body;
  return (
    statement.type.endsWith("Declaration") || statement.type.startsWith("TS")
  );
}

function indentText(
  source: string,
  range: TextSpan,
  tokens: readonly unknown[],
  indent: string,
  eol: string,
) {
  const continuations = new Set<number>();
  for (const token of tokens) {
    if (!textSpan(token) || token.end < range.start || token.start >= range.end)
      continue;
    // Inserting whitespace inside a template, JSX text, or a continued string changes its value.
    const tokenText = source.slice(token.start, Math.min(token.end, range.end));
    for (
      let newline = tokenText.indexOf("\n");
      newline !== -1;
      newline = tokenText.indexOf("\n", newline + 1)
    )
      continuations.add(token.start + newline + 1);
  }
  let lineStart = range.start;
  return source
    .slice(range.start, range.end)
    .split(eol)
    .map((line) => {
      const result =
        continuations.has(lineStart) || !line.trim() ? line : indent + line;
      lineStart += line.length + eol.length;
      return result;
    })
    .join(eol);
}

const FUNCTION_BODIES = new Set([
  "ArrowFunctionExpression",
  "ClassMethod",
  "ClassPrivateMethod",
  "FunctionDeclaration",
  "FunctionExpression",
  "ObjectMethod",
]);

function hasInvalidCleanupStatement(finalizer: SyntaxNode) {
  const pending = [{ node: finalizer, nestedFunction: false }];
  for (let entry = pending.pop(); entry; entry = pending.pop()) {
    const { node } = entry;
    const nestedFunction =
      entry.nestedFunction || FUNCTION_BODIES.has(node.type);
    if (
      /^(ImportDeclaration|Export.*Declaration|TSImportEqualsDeclaration|TSExportAssignment|TSNamespaceExportDeclaration)$/.test(
        node.type,
      )
    )
      return true;
    if (!nestedFunction && /^(Return|Break|Continue)Statement$/.test(node.type))
      return true;
    for (const value of Object.values(node)) {
      if (syntaxNode(value)) pending.push({ node: value, nestedFunction });
      else if (Array.isArray(value)) {
        for (const child of value) {
          if (syntaxNode(child)) pending.push({ node: child, nestedFunction });
        }
      }
    }
  }
  return false;
}

export function surroundText({
  source,
  start,
  end,
  path,
  mode,
  input,
  indent,
  eol,
}: {
  source: string;
  start: number;
  end: number;
  path: string;
  mode: SurroundMode;
  input: string;
  indent: string;
  eol: string;
}) {
  if (source.length > MAX_SOURCE_CODE_UNITS)
    return { kind: "sourceLimit" } as const;
  const selected = source.slice(start, end);
  const body = selected.trim();
  start += selected.length - selected.trimStart().length;
  end = start + body.length;
  const lineStart = source.lastIndexOf("\n", start - 1) + 1;
  const lineBreak = source.indexOf("\n", end);
  const indentation = source.slice(lineStart, start);
  if (
    !body ||
    /[^\t ]/.test(indentation) ||
    /[^\t \r]/.test(
      source.slice(end, lineBreak === -1 ? source.length : lineBreak),
    )
  )
    return { kind: "selection" } as const;

  const plugins: ParserPlugin[] = ["decoratorAutoAccessors"];
  if (/\.(?:[cm]?ts|tsx)$/i.test(path))
    plugins.push(["typescript", { dts: /\.d\.[cm]?ts$/i.test(path) }]);
  if (!/\.[cm]?ts$/i.test(path)) plugins.push("jsx");
  let options: ParserOptions = {
    // TypeScript in .cts files can declare imports and exports, while top-level await remains invalid.
    allowImportExportEverywhere: /\.cts$/i.test(path),
    sourceType: /\.c[jt]s$/i.test(path)
      ? "commonjs"
      : /\.m[jt]s$/i.test(path)
        ? "module"
        : "unambiguous",
    plugins: [...plugins, "decorators-legacy"],
  };
  let parsed;
  try {
    parsed = parse(source, { ...options, tokens: true });
  } catch {
    options = { ...options, plugins: [...plugins, "decorators"] };
    try {
      parsed = parse(source, { ...options, tokens: true });
    } catch {
      return { kind: "source" } as const;
    }
  }
  const selectedCode = selectedCodeSpan(
    source,
    parsed.tokens ?? [],
    start,
    end,
  );
  if (!selectedCode) return { kind: "selection" } as const;
  if (selectedCode.kind !== "ready") return selectedCode;
  const statements = selectedStatements(
    parsed.program,
    selectedCode.start,
    selectedCode.end,
  );
  if (!statements) return { kind: "selection" } as const;
  if (statements.some(movesDeclaration))
    return { kind: "declaration" } as const;
  if (input.length > MAX_INPUT_CODE_UNITS)
    return { kind: "inputLimit" } as const;

  const value = input.trim().replace(/\r\n?|\n/g, eol);
  const inner = indentText(
    source,
    { start: lineStart, end },
    parsed.tokens ?? [],
    indent,
    eol,
  );
  const sameSourceType: ParserOptions = {
    ...options,
    sourceType:
      options.sourceType === "unambiguous"
        ? parsed.program.sourceType
        : options.sourceType,
  };
  const before = source.slice(0, start);
  const after = source.slice(end);
  try {
    if (mode === "if") {
      const opening = `if (${value}) `;
      const wrapped = `${opening}{${eol}${inner}${eol}${indentation}}`;
      const replacement = before + wrapped + after;
      const revised = parse(replacement, sameSourceType);
      const [statement] =
        selectedStatements(revised.program, start, start + wrapped.length) ??
        [];
      if (
        statement?.type !== "IfStatement" ||
        statement.end !== start + wrapped.length ||
        !("consequent" in statement) ||
        !syntaxNode(statement.consequent) ||
        statement.consequent.start !== start + opening.length
      )
        return { kind: "input" } as const;
      return { kind: "ready", replacement } as const;
    }

    const opening = `try {${eol}${inner}${eol}${indentation}} finally {${eol}`;
    const closing = `${eol}${indentation}}`;
    const draft = before + opening + value + closing + after;
    const revised = parse(draft, { ...sameSourceType, tokens: true });
    const cleanupStart = before.length + opening.length;
    const cleanupEnd = cleanupStart + value.length;
    const [statement] =
      selectedStatements(revised.program, start, cleanupEnd + closing.length) ??
      [];
    const finalizer =
      statement && "finalizer" in statement && statement.finalizer;
    if (
      statement?.type !== "TryStatement" ||
      statement.end !== cleanupEnd + closing.length ||
      !syntaxNode(finalizer) ||
      finalizer.start !== cleanupStart - eol.length - 1 ||
      !("body" in finalizer) ||
      !Array.isArray(finalizer.body) ||
      !finalizer.body.length ||
      hasInvalidCleanupStatement(finalizer)
    )
      return { kind: "input" } as const;
    const cleanUpText = indentText(
      draft,
      { start: cleanupStart, end: cleanupEnd },
      revised.tokens ?? [],
      indentation + indent,
      eol,
    );
    return {
      kind: "ready",
      replacement: before + opening + cleanUpText + closing + after,
    } as const;
  } catch {
    return { kind: "input" } as const;
  }
}
