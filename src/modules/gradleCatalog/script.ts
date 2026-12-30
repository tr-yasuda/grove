const MAX_INTERPOLATION_DEPTH = 32;
const word =
  /[\p{L}\p{Nl}\p{Sc}\p{Pc}\d][\p{L}\p{Nl}\p{Sc}\p{Pc}\p{Nd}\p{Mc}\p{Mn}\p{Cf}]*/uy;
const accessorPart = /^[A-Za-z][A-Za-z0-9]*$/;
export type CatalogSection = "libraries" | "plugins" | "bundles";
export type CatalogAlias = { section: CatalogSection; alias: string };
type ScriptToken = { index: number; end: number; text: string };
const expressionKeywords = new Set(["return", "throw", "case", "in", "assert"]);

function at(pattern: RegExp, source: string, offset: number) {
  pattern.lastIndex = offset;
  return pattern.exec(source)?.[0];
}

function commentEnd(source: string, offset: number, kotlin: boolean) {
  if (source.startsWith("//", offset))
    return offset + (at(/[^\r\n]*/y, source, offset)?.length ?? 0);
  if (!source.startsWith("/*", offset)) return;
  let nesting = 1;
  for (let index = offset + 2; index < source.length; index++) {
    if (kotlin && source.startsWith("/*", index)) {
      nesting++;
      index++;
    } else if (source.startsWith("*/", index)) {
      if (--nesting === 0) return index + 2;
      index++;
    }
  }
  return source.length;
}

function stringMode(
  source: string,
  offset: number,
  kotlin: boolean,
  afterValue: boolean,
) {
  const character = source[offset];
  if (character === '"' || character === "'") {
    const triple = character.repeat(3);
    return source.startsWith(triple, offset) && (!kotlin || character === '"')
      ? triple
      : character;
  }
  if (kotlin) return character === "`" ? character : undefined;
  if (source.startsWith("$/", offset)) return "$/";
  if (character === "/" && !afterValue) return "/";
}

function stringEnd(
  source: string,
  offset: number,
  mode: string,
  kotlin: boolean,
  depth: number,
) {
  const end = mode === "$/" ? "/$" : mode;
  const interpolated = mode[0] === '"' || mode === "/" || mode === "$/";
  for (let index = offset + mode.length; index < source.length; index++) {
    const character = source[index];
    if (
      mode === "$/" &&
      character === "$" &&
      /[/$]/.test(source[index + 1] ?? "")
    ) {
      index++;
    } else if (
      character === "\\" &&
      mode !== "$/" &&
      mode !== "`" &&
      !(kotlin && mode === '"""') &&
      (mode !== "/" || source[index + 1] === "/")
    ) {
      index++;
    } else if (interpolated && source.startsWith("${", index)) {
      if (depth === MAX_INTERPOLATION_DEPTH) return source.length;
      index = interpolationEnd(source, index + 2, kotlin, depth + 1) - 1;
    } else if (source.startsWith(end, index)) {
      let next = index + end.length;
      if (mode.length === 3) {
        while (source[next] === mode[0]) next++;
      }
      return next;
    } else if (
      (character === "\r" || character === "\n") &&
      (mode === "'" || mode === '"' || mode === "`")
    ) {
      return source.length;
    }
  }
  return source.length;
}

function interpolationEnd(
  source: string,
  offset: number,
  kotlin: boolean,
  depth: number,
) {
  let braces = 1;
  for (const { index, text } of scriptTokens(source, kotlin, offset, depth)) {
    if (text === "{") braces++;
    if (text === "}" && --braces === 0) return index + 1;
  }
  return source.length;
}

function* scriptTokens(
  source: string,
  kotlin: boolean,
  start = 0,
  depth = 0,
): Generator<ScriptToken, void> {
  let afterValue = false;
  let continuationDepth = 0;
  const shebang =
    !kotlin &&
    start === 0 &&
    at(/\uFEFF?[ \t]*#![^\r\n]*(?:(?:\r\n|\r|\n)#![^\r\n]*)*/y, source, 0);
  for (let index = shebang ? shebang.length : start; index < source.length;) {
    const character = source[index]!;
    if (/\s/.test(character)) {
      if (
        !kotlin &&
        !continuationDepth &&
        (character === "\r" || character === "\n")
      )
        afterValue = false;
      index++;
      continue;
    }
    const comment = commentEnd(source, index, kotlin);
    if (comment !== undefined) {
      index = comment;
      continue;
    }
    const mode = stringMode(source, index, kotlin, afterValue);
    if (mode) {
      const end = stringEnd(source, index, mode, kotlin, depth);
      const text = mode === "`" ? source.slice(index, end) : mode;
      yield { index, end, text };
      index = end;
      afterValue = true;
      continue;
    }
    const identifier = at(word, source, index);
    const increment = at(/\+\+|--/y, source, index);
    const operator = at(/\?\.|!!\.|\*\.|\.@|::|->|===|==|=~/y, source, index);
    const text = identifier ?? increment ?? operator ?? character;
    const end = index + text.length;
    yield { index, end, text };
    if (text === "(" || text === "[") continuationDepth++;
    if (continuationDepth && (text === ")" || text === "]"))
      continuationDepth--;
    if (!increment)
      afterValue =
        identifier !== undefined
          ? !expressionKeywords.has(identifier)
          : /[)\]}]/.test(character);
    index = end;
  }
}

function catalogAccessor(
  tokens: Generator<ScriptToken, void>,
  separator: ScriptToken,
  rootEnd: number,
  cursor: number,
  kotlin: boolean,
): CatalogAlias | undefined {
  const parts: string[] = [];
  let cursorInAlias = cursor <= rootEnd;
  let following: ScriptToken | void = separator;
  while (following?.text === ".") {
    const dot = following.index;
    const part = tokens.next().value;
    if (!part) return;
    const name =
      part.text.startsWith("`") && part.text.endsWith("`")
        ? part.text.slice(1, -1)
        : part.text;
    if (!accessorPart.test(name)) return;
    following = tokens.next().value;
    if ((name === "get" || name === "asProvider") && following?.text === "(") {
      following = undefined;
      break;
    }
    parts.push(name);
    cursorInAlias ||=
      cursor === dot || (cursor >= part.index && cursor <= part.end);
  }
  if (
    !cursorInAlias ||
    following?.text === "(" ||
    following?.text.endsWith(".")
  )
    return;
  const group = kotlin
    ? parts[0]
    : parts[0]?.replace(/^[A-Z]/, (initial) => initial.toLowerCase());
  if (group === "versions") return;
  const section =
    group === "plugins" || group === "bundles" ? group : "libraries";
  const alias = (section === "libraries" ? parts : parts.slice(1)).join(".");
  if (alias) return { section, alias };
}

const parameterToken = /^(?:[\p{L}\p{N}_$]+|`[\p{L}\p{N}_$]+`|[,.?:<>[\]])$/u;
const expressionContinuation = /^[.!?%&|*/+=,:<>-]+$/;
const groovyReturnType =
  /^(?:[A-Z][\w$]*|def|void|boolean|byte|char|short|int|long|float|double)$/;
type ScriptScope = {
  definesLibs: boolean;
  closureHeader?: "parameters" | "declaresLibs";
  expressionParentheses?: number;
  initializerParentheses?: number;
};
type Parenthesis = {
  scope: ScriptScope;
  kind:
    | "destructuring"
    | "lambdaDestructuring"
    | "parameters"
    | "cases"
    | "expression";
  definesLibs: boolean;
};

export function gradleCatalogAt(
  source: string,
  cursor: number,
  kotlin: boolean,
): CatalogAlias | undefined {
  const declarations = kotlin ? ["val", "var"] : ["def"];
  const scopes: ScriptScope[] = [{ definesLibs: false }];
  const parentheses: Parenthesis[] = [];
  let nextBody:
    | { definesLibs: boolean; cases: boolean; returnType?: boolean }
    | undefined;
  let last = "";
  let lastEnd = 0;
  let beforeLast = "";
  for (const token of scriptTokens(source, kotlin)) {
    if (token.index > cursor) break;
    const previous = last;
    const previousEnd = lastEnd;
    const beforePrevious = beforeLast;
    beforeLast = last;
    last = token.text;
    lastEnd = token.end;

    const scope = scopes[scopes.length - 1]!;
    const endsFunctionBody = scope.expressionParentheses === parentheses.length;
    const endsInitializer = scope.initializerParentheses === parentheses.length;
    if (
      (endsFunctionBody || endsInitializer) &&
      (token.text === ";" ||
        (!expressionContinuation.test(previous) &&
          !expressionContinuation.test(token.text) &&
          token.text !== "{" &&
          /[\r\n]/.test(source.slice(previousEnd, token.index))))
    ) {
      if (endsFunctionBody) scope.expressionParentheses = undefined;
      if (endsInitializer) {
        scope.initializerParentheses = undefined;
        scope.definesLibs = true;
      }
    }

    const closureHeader = scope.closureHeader;
    if (scope.closureHeader && !parameterToken.test(token.text)) {
      if (token.text === "->" && scope.closureHeader === "declaresLibs")
        scope.definesLibs = true;
      scope.closureHeader = undefined;
    }
    if (token.text === "{") {
      scopes.push({
        definesLibs:
          scope.definesLibs ||
          scope.expressionParentheses !== undefined ||
          !!nextBody?.definesLibs,
        closureHeader:
          previous === "when" || nextBody?.cases ? undefined : "parameters",
      });
      nextBody = undefined;
      continue;
    }
    if (kotlin && token.text === "=" && nextBody?.definesLibs) {
      scope.expressionParentheses = parentheses.length;
      nextBody = undefined;
      continue;
    }
    if (nextBody) {
      if (kotlin && token.text === ":") nextBody.returnType = true;
      else if (!nextBody.returnType || !parameterToken.test(token.text))
        nextBody = undefined;
    }
    if (token.text === "}") {
      if (scopes.length > 1) scopes.pop();
      continue;
    }
    if (token.text === "(") {
      let kind: Parenthesis["kind"] = "expression";
      if (declarations.includes(previous)) kind = "destructuring";
      else if (
        kotlin &&
        closureHeader &&
        (previous === "{" || previous === ",")
      )
        kind = "lambdaDestructuring";
      else if (previous === "when" || previous === "switch") kind = "cases";
      else if (
        previous === "for" ||
        previous === "catch" ||
        (kotlin
          ? beforePrevious === "fun"
          : groovyReturnType.test(beforePrevious))
      )
        kind = "parameters";
      parentheses.push({
        scope,
        kind,
        definesLibs:
          kind === "lambdaDestructuring" && closureHeader === "declaresLibs",
      });
      continue;
    }
    if (token.text === ")") {
      const closed = parentheses.pop();
      if (closed?.kind === "lambdaDestructuring") {
        scope.closureHeader = closed.definesLibs
          ? "declaresLibs"
          : "parameters";
      } else if (closed?.kind === "destructuring" && closed.definesLibs) {
        scope.initializerParentheses = parentheses.length;
      } else if (closed?.kind === "cases" || closed?.definesLibs) {
        nextBody = {
          cases: closed.kind === "cases",
          definesLibs: closed.definesLibs,
        };
      }
      continue;
    }

    const qualified =
      previous.endsWith(".") || previous === ".@" || previous === "::";
    if (qualified || (token.text !== "libs" && token.text !== "`libs`"))
      continue;
    const tokens = scriptTokens(source, kotlin, token.end);
    const following = tokens.next().value;
    const parenthesis = parentheses[parentheses.length - 1];
    const parameter =
      parenthesis?.scope === scope &&
      (parenthesis.kind === "parameters" ||
        parenthesis.kind === "lambdaDestructuring" ||
        (kotlin && following?.text === ":"));
    if (
      parameter &&
      [":", "in", ")", ",", "="].includes(following?.text ?? "")
    ) {
      parenthesis.definesLibs = true;
    } else if (
      parenthesis?.scope === scope &&
      (parenthesis.kind === "destructuring" ||
        (parenthesis.kind === "cases" && declarations.includes(previous)))
    ) {
      parenthesis.definesLibs = true;
    } else if (
      following?.text === "=" &&
      (!kotlin || declarations.includes(previous))
    ) {
      scope.initializerParentheses = parentheses.length;
    } else if (declarations.includes(previous) && following?.text !== "(") {
      if (kotlin && following?.text === ":")
        scope.initializerParentheses = parentheses.length;
      else scope.definesLibs = true;
    } else if (
      scope.closureHeader &&
      (following?.text === "->" ||
        following?.text === "," ||
        (kotlin && following?.text === ":"))
    ) {
      scope.closureHeader = "declaresLibs";
    } else if (
      following?.text === "." &&
      !scope.definesLibs &&
      scope.expressionParentheses === undefined
    ) {
      const alias = catalogAccessor(
        tokens,
        following,
        token.end,
        cursor,
        kotlin,
      );
      if (alias) return alias;
    }
  }
}

export function hasGradleCatalogRename(source: string, kotlin: boolean) {
  for (const { text } of scriptTokens(source, kotlin)) {
    if (
      text === "defaultLibrariesExtensionName" ||
      text === "`defaultLibrariesExtensionName`"
    )
      return true;
  }
  return false;
}
