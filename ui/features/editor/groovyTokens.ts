import type { languages } from "monaco-editor/editor/editor.api.js";

const TOKENIZATION_LINE_LIMIT_UTF16 = 20_000;

const keywords = new Set([
  "abstract",
  "as",
  "assert",
  "boolean",
  "break",
  "byte",
  "case",
  "catch",
  "char",
  "class",
  "const",
  "continue",
  "def",
  "default",
  "do",
  "double",
  "else",
  "enum",
  "extends",
  "false",
  "final",
  "finally",
  "float",
  "for",
  "goto",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "int",
  "interface",
  "long",
  "native",
  "new",
  "null",
  "package",
  "private",
  "protected",
  "public",
  "return",
  "short",
  "static",
  "strictfp",
  "super",
  "switch",
  "synchronized",
  "this",
  "threadsafe",
  "throw",
  "throws",
  "trait",
  "transient",
  "true",
  "try",
  "var",
  "void",
  "volatile",
  "while",
]);
const identifierStart = "[\\p{L}\\p{Nl}\\p{Sc}\\p{Pc}]";
const identifierCharacter =
  "[\\p{L}\\p{Nl}\\p{Sc}\\p{Pc}\\p{Nd}\\p{Mc}\\p{Mn}\\p{Cf}]";
const identifier = new RegExp(
  identifierStart + identifierCharacter + "*",
  "uy",
);
const pathComponent =
  "(?!\\$)" + identifierStart + "(?:(?!\\$)" + identifierCharacter + ")*";
const interpolationPath = new RegExp(
  "\\$" + pathComponent + "(?:\\." + pathComponent + ")*",
  "uy",
);
const number =
  /(?:0x(?:[\da-f][\da-f_]*(?:\.[\da-f_]*)?|\.[\da-f][\da-f_]*)p[+-]?\d[\d_]*[fdg]?|0x[\da-f][\da-f_]*[lig]?|0b[01][01_]*[lig]?|(?:\d[\d_]*(?:\.\d[\d_]*)?|\.\d[\d_]*)(?:e[+-]?\d[\d_]*)?[fdgli]?)/iy;
const continuedQuoteEscape = /\\(?:.|$)/y;
// Groovy includes the first one or two quotes of a run of four or five in the string.
const stringSyntax = {
  "'": { end: /'/y, escape: continuedQuoteEscape, interpolates: false },
  '"': { end: /"/y, escape: continuedQuoteEscape, interpolates: true },
  "'''": {
    end: /'''(?!'{1,2}(?!'))/y,
    escape: continuedQuoteEscape,
    interpolates: false,
  },
  '"""': {
    end: /"""(?!"{1,2}(?!"))/y,
    escape: continuedQuoteEscape,
    interpolates: true,
  },
  "/": { end: /\//y, escape: /\\\//y, interpolates: true },
  "/$": { end: /\/\$/y, escape: /\$[/$]/y, interpolates: true },
};
type StringMode = keyof typeof stringSyntax;
type Mode = StringMode | "comment" | ")" | "try)" | "]" | "}" | "interpolation";
type Frame = Readonly<{ mode: Mode; parent?: Frame }>;
type ScriptHeader = "firstLine" | "continuing" | "finished";
type PreviousToken =
  | "value"
  | "valueBeforeNewline"
  | "member"
  | "try"
  | "other";

const valueKeywords = new Set([
  "as",
  "false",
  "null",
  "super",
  "this",
  "trait",
  "true",
  "var",
]);
const brackets = new Map<string, Mode>([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
]);
const compoundOperator = /(?:\.\.[.<]?|\+\+|--|!in(?=[ \t[({]|$))/y;
const memberOperator = /(?:\.&|::|\?\?\.|\?\.|\*\.|\.)/y;

function matchAt(pattern: RegExp, line: string, offset: number) {
  pattern.lastIndex = offset;
  return pattern.exec(line)?.[0];
}

function stringOpening(
  line: string,
  offset: number,
  previous: PreviousToken,
): StringMode | undefined {
  const character = line[offset];
  if (character === "/" && previous !== "value") return "/";
  if (line.startsWith("$/", offset)) return "/$";
  if (line.startsWith("'''", offset)) return "'''";
  if (line.startsWith('"""', offset)) return '"""';
  if (character === "'" || character === '"') return character;
}

function stringMode(mode: Mode | undefined): mode is StringMode {
  return mode !== undefined && Object.hasOwn(stringSyntax, mode);
}

function sameStack(left: Frame | undefined, right: Frame | undefined) {
  while (left !== right) {
    if (!left || !right || left.mode !== right.mode) return false;
    left = left.parent;
    right = right.parent;
  }
  return true;
}

class GroovyState implements languages.IState {
  readonly stack: Frame | undefined;
  readonly previous: PreviousToken;
  readonly scriptHeader: ScriptHeader;

  constructor(
    stack: Frame | undefined,
    previous: PreviousToken,
    scriptHeader: ScriptHeader = "finished",
  ) {
    this.stack = stack;
    this.previous = previous;
    this.scriptHeader = scriptHeader;
  }

  clone() {
    return this;
  }

  equals(other: languages.IState) {
    return (
      other instanceof GroovyState &&
      this.previous === other.previous &&
      this.scriptHeader === other.scriptHeader &&
      sameStack(this.stack, other.stack)
    );
  }
}

export const groovyTokens = {
  getInitialState: () => new GroovyState(undefined, "other", "firstLine"),

  tokenize(line: string, state: GroovyState) {
    // Monaco's Monarch provider also skips lines at its 20,000-code-unit default.
    if (line.length >= TOKENIZATION_LINE_LIMIT_UTF16)
      return { tokens: [], endState: new GroovyState(undefined, "other") };

    // Groovy skips spaces and tabs before the first shebang, but continuation
    // lines belong to the same token only when they start with "#!".
    if (
      (state.scriptHeader === "firstLine" && /^[ \t]*#!/.test(line)) ||
      (state.scriptHeader === "continuing" && line.startsWith("#!"))
    )
      return {
        tokens: [{ startIndex: 0, scopes: "comment" }],
        endState: new GroovyState(undefined, "other", "continuing"),
      };

    const tokens: languages.IToken[] = [];
    let stack = state.stack;
    let previous = state.previous;
    let continuedLine = false;
    let offset = 0;
    const emit = (scopes: string, length: number) => {
      if (tokens.at(-1)?.scopes !== scopes)
        tokens.push({ startIndex: offset, scopes });
      offset += length;
    };

    while (offset < line.length) {
      const character = line[offset];
      const mode = stack?.mode;
      if (stack?.mode === "comment") {
        const end = line.indexOf("*/", offset);
        if (end === -1) {
          emit("comment", line.length - offset);
        } else {
          emit("comment", end + 2 - offset);
          stack = stack.parent;
        }
        continue;
      }

      if (stack && stringMode(stack.mode)) {
        const syntax = stringSyntax[stack.mode];
        const end = matchAt(syntax.end, line, offset);
        const escape = end ? undefined : matchAt(syntax.escape, line, offset);
        if (end) {
          emit("string", end.length);
          stack = stack.parent;
          previous = "value";
        } else if (escape) {
          emit("string", escape.length);
          continuedLine = escape === "\\";
        } else if (syntax.interpolates && character === "$") {
          if (line[offset + 1] === "{") {
            stack = { mode: "interpolation", parent: stack };
            previous = "other";
            emit("variable", 2);
          } else {
            const path = matchAt(interpolationPath, line, offset);
            emit(path ? "variable" : "string", path?.length ?? 1);
          }
        } else {
          emit("string", 1);
        }
        continue;
      }

      if (line.startsWith("//", offset)) {
        emit("comment", line.length - offset);
        continue;
      }
      if (line.startsWith("/*", offset)) {
        stack = { mode: "comment", parent: stack };
        emit("comment", 2);
        continue;
      }
      const openedString = stringOpening(line, offset, previous);
      if (openedString) {
        stack = { mode: openedString, parent: stack };
        emit("string", openedString.length);
        continue;
      }

      if (character === "}" && stack?.mode === "interpolation") {
        stack = stack.parent;
        emit("variable", 1);
        continue;
      }

      const closingBracket = brackets.get(character);
      if (closingBracket) {
        stack = {
          mode:
            character === "(" && previous === "try" ? "try)" : closingBracket,
          parent: stack,
        };
        previous = "other";
      } else if (character === ")" || character === "]" || character === "}") {
        if (mode === character || (mode === "try)" && character === ")"))
          stack = stack?.parent;
        previous = "value";
      } else if (character === " " || character === "\t") {
        emit("", 1);
        continue;
      } else if (character === "\\" && offset + 1 === line.length) {
        continuedLine = true;
      } else {
        const word = matchAt(identifier, line, offset);
        if (word) {
          const keyword = keywords.has(word);
          emit(keyword ? "keyword" : "", word.length);
          if (previous === "member") previous = "value";
          else if (word === "try") previous = "try";
          else if (word === "in")
            previous =
              previous === "value" || previous === "valueBeforeNewline"
                ? "other"
                : "value";
          else
            previous = keyword && !valueKeywords.has(word) ? "other" : "value";
          continue;
        }
        const operator = matchAt(compoundOperator, line, offset);
        if (operator) {
          emit(operator === "!in" ? "keyword" : "", operator.length);
          previous = operator === "++" || operator === "--" ? "value" : "other";
          continue;
        }
        const numeric = matchAt(number, line, offset);
        if (numeric) {
          emit("number", numeric.length);
          previous = "value";
          continue;
        }
        const member = matchAt(memberOperator, line, offset);
        if (member) {
          emit("", member.length);
          previous = "member";
          continue;
        }
        if (character !== "@" || previous !== "member") previous = "other";
      }
      emit("", 1);
    }

    if (!continuedLine && (stack?.mode === "'" || stack?.mode === '"')) {
      stack = stack.parent;
      previous = "value";
    }
    // A newline inside (...) or [...] does not separate tokens in Groovy.
    if (
      !continuedLine &&
      !stringMode(stack?.mode) &&
      stack?.mode !== "comment" &&
      stack?.mode !== ")" &&
      stack?.mode !== "]"
    ) {
      if (previous === "value") previous = "valueBeforeNewline";
      else if (previous === "try") previous = "other";
    }

    return { tokens, endState: new GroovyState(stack, previous) };
  },
} satisfies languages.TokensProvider;
