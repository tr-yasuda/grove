import { languages } from "monaco-editor/editor/editor.api.js";

const COLOR_TOKENS_PER_LINE_LIMIT = 20_000;
// Monaco excludes regexp tokens from bracket matching. After the color-token
// limit, the remaining text needs this metadata so raw brackets cannot match.
const unclassifiedTailScope = "source.regexp.json5";
const TOKENIZATION_NESTING_LIMIT = 100;

type Container = "objectKey" | "objectValue" | "array";
type OpenText = "comment" | "'" | '"';

class Json5State implements languages.IState {
  readonly containers: readonly Container[];
  readonly openText: OpenText | undefined;

  constructor(containers: readonly Container[], openText?: OpenText) {
    this.containers = containers;
    this.openText = openText;
  }

  clone() {
    return this;
  }

  equals(other: languages.IState) {
    return (
      other instanceof Json5State &&
      this.openText === other.openText &&
      this.containers.length === other.containers.length &&
      this.containers.every((mode, index) => mode === other.containers[index])
    );
  }
}

const initialState = new Json5State([]);
const skippedLine = { tokens: [], endState: initialState };

const whitespace = /[ \t\v\f\r\n\u2028\u2029\uFEFF\p{Zs}]+/uy;
const lineComment = /\/\/[^\n\r\u2028\u2029]*/y;
const identifier =
  /(?:[\p{L}\p{Nl}$_]|\\u[\da-fA-F]{4})(?:[\p{L}\p{Nl}\p{Mn}\p{Mc}\p{Nd}\p{Pc}$\u200C\u200D]|\\u[\da-fA-F]{4})*/uy;
const numberLiteral =
  /[+-]?(?:Infinity|NaN|0[xX][\da-fA-F]+|(?:0|[1-9]\d*)(?:\.\d*)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)/y;
const keywords = new Set(["true", "false", "null"]);

function matchAt(pattern: RegExp, line: string, offset: number) {
  pattern.lastIndex = offset;
  return pattern.exec(line)?.[0];
}

const json5Tokens = {
  getInitialState: () => initialState,

  tokenize(line: string, state: Json5State) {
    const tokens: languages.IToken[] = [];
    const containers = [...state.containers];
    let openText = state.openText;
    let continuedString = false;
    let offset = 0;
    function emit(length: number, scopes: string) {
      if (
        tokens.length <= COLOR_TOKENS_PER_LINE_LIMIT &&
        tokens.at(-1)?.scopes !== scopes
      ) {
        tokens.push({
          startIndex: offset,
          scopes:
            tokens.length === COLOR_TOKENS_PER_LINE_LIMIT
              ? unclassifiedTailScope
              : scopes,
        });
      }
      offset += length;
    }

    while (offset < line.length) {
      const container = containers.at(-1);
      const quotedScope =
        container === "objectKey" ? "key.string.json5" : "string.json5";

      if (openText === "comment") {
        const end = line.indexOf("*/", offset);
        if (end === -1) {
          emit(line.length - offset, "comment.json5");
        } else {
          emit(end + 2 - offset, "comment.json5");
          openText = undefined;
        }
        continue;
      }

      if (openText) {
        let end = offset;
        while (end < line.length) {
          const character = line[end++];
          if (character === openText) {
            openText = undefined;
            break;
          }
          if (character === "\\") {
            continuedString = end === line.length;
            if (!continuedString) end++;
          }
        }
        emit(end - offset, quotedScope);
        continue;
      }

      const spaces = matchAt(whitespace, line, offset);
      if (spaces) {
        emit(spaces.length, "");
        continue;
      }
      const comment = matchAt(lineComment, line, offset);
      if (comment) {
        emit(comment.length, "comment.json5");
        continue;
      }
      if (line.startsWith("/*", offset)) {
        openText = "comment";
        emit(2, "comment.json5");
        continue;
      }

      const character = line[offset];
      if (character === "'" || character === '"') {
        openText = character;
        emit(1, quotedScope);
        continue;
      }

      switch (character) {
        case "{":
        case "[":
          if (containers.length === TOKENIZATION_NESTING_LIMIT)
            return skippedLine;
          containers.push(character === "{" ? "objectKey" : "array");
          emit(
            1,
            character === "{"
              ? "delimiter.curly.json5"
              : "delimiter.square.json5",
          );
          continue;
        case "}":
          if (container === "objectKey" || container === "objectValue")
            containers.pop();
          emit(1, "delimiter.curly.json5");
          continue;
        case "]":
          if (container === "array") containers.pop();
          emit(1, "delimiter.square.json5");
          continue;
        case ":":
          if (container === "objectKey")
            containers[containers.length - 1] = "objectValue";
          emit(1, "delimiter.json5");
          continue;
        case ",":
          if (container === "objectValue")
            containers[containers.length - 1] = "objectKey";
          emit(1, "delimiter.json5");
          continue;
      }

      const name = matchAt(identifier, line, offset);
      if (name) {
        let scope = "";
        if (container === "objectKey") scope = "key.json5";
        else if (keywords.has(name)) scope = "keyword.json5";
        else if (name === "Infinity" || name === "NaN") scope = "number.json5";
        emit(name.length, scope);
        continue;
      }

      const number = matchAt(numberLiteral, line, offset);
      if (number) {
        emit(number.length, "number.json5");
        continue;
      }
      emit(1, "");
    }

    return {
      tokens,
      endState: new Json5State(
        containers,
        openText === "comment" || continuedString ? openText : undefined,
      ),
    };
  },
};

export function registerJson5Language() {
  const id = "json5";
  languages.register({ id, extensions: [".json5"], aliases: ["JSON5"] });
  languages.setLanguageConfiguration(id, {
    comments: { lineComment: "//", blockComment: ["/*", "*/"] },
    brackets: [
      ["{", "}"],
      ["[", "]"],
    ],
  });
  languages.setTokensProvider(id, json5Tokens);
}
