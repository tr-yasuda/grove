const MAX_INTERPOLATION_DEPTH = 32;
const word =
  /[\p{L}\p{Nl}\p{Sc}\p{Pc}\d][\p{L}\p{Nl}\p{Sc}\p{Pc}\p{Nd}\p{Mc}\p{Mn}\p{Cf}]*/uy;
const accessorPart = /^[A-Za-z][A-Za-z0-9]*$/;
const nonLibraryGroup = /^(?:bundles|plugins|versions)(?:\.|$)/;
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

function* scriptTokens(source: string, kotlin: boolean, start = 0, depth = 0) {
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
      yield { index, text: mode };
      index = stringEnd(source, index, mode, kotlin, depth);
      afterValue = true;
      continue;
    }
    const identifier = at(word, source, index);
    const increment = at(/\+\+|--/y, source, index);
    const memberOperator = at(/\?\.|!!\.|\*\./y, source, index);
    const text = identifier ?? increment ?? memberOperator ?? character;
    yield { index, text };
    if (text === "(" || text === "[") continuationDepth++;
    if (continuationDepth && (text === ")" || text === "]"))
      continuationDepth--;
    if (!increment)
      afterValue =
        identifier !== undefined
          ? !expressionKeywords.has(identifier)
          : /[)\]}]/.test(character);
    index += text.length;
  }
}

function libraryAccessor(
  source: string,
  root: number,
  cursor: number,
  kotlin: boolean,
) {
  const tokens = scriptTokens(source, kotlin, root + 4);
  const parts: string[] = [];
  let cursorInAlias = cursor <= root + 4;
  let following = tokens.next().value;
  while (following?.text === ".") {
    const separator = following.index;
    const part = tokens.next().value;
    if (!part || !accessorPart.test(part.text)) return;
    following = tokens.next().value;
    if (
      (part.text === "get" || part.text === "asProvider") &&
      following?.text === "("
    ) {
      following = undefined;
      break;
    }
    parts.push(part.text);
    cursorInAlias ||=
      cursor === separator ||
      (cursor >= part.index && cursor <= part.index + part.text.length);
  }
  const alias = parts.join(".");
  if (
    cursorInAlias &&
    alias &&
    following?.text !== "(" &&
    !following?.text.endsWith(".") &&
    !nonLibraryGroup.test(alias)
  )
    return alias;
}

export function gradleLibraryAt(
  source: string,
  cursor: number,
  kotlin: boolean,
) {
  let previous = "";
  for (const token of scriptTokens(source, kotlin)) {
    if (token.index > cursor) break;
    if (token.text === "libs" && !previous.endsWith(".")) {
      const alias = libraryAccessor(source, token.index, cursor, kotlin);
      if (alias) return alias;
    }
    previous = token.text;
  }
}

export function hasGradleCatalogRename(source: string, kotlin: boolean) {
  const property = "defaultLibrariesExtensionName";
  for (const { text, index } of scriptTokens(source, kotlin)) {
    if (
      text === property ||
      (kotlin && text === "`" && source.startsWith("`" + property + "`", index))
    )
      return true;
  }
  return false;
}
