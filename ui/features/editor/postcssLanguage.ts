import { languages } from "monaco-editor/editor/editor.api.js";

export function registerPostcssLanguage() {
  const id = "postcss";
  languages.register({
    id,
    extensions: [".pcss", ".postcss"],
    aliases: ["PostCSS"],
  });
  languages.setLanguageConfiguration(id, {
    comments: { blockComment: ["/*", "*/"] },
    brackets: [
      ["{", "}"],
      ["[", "]"],
      ["(", ")"],
    ],
  });
  languages.setMonarchTokensProvider(id, {
    defaultToken: "",
    ignoreCase: true,
    identifier:
      /(?:[\w\u0080-\uFFFF-]|\\(?:(?:[\da-fA-F]{6}|[\da-fA-F]{1,5}(?![\da-fA-F]))[ \t]?|[^\da-fA-F\r\n]))+/,
    blockComment: /\/\*(?:[^*]|\*(?!\/))*\*\//,
    openComment: /\/\*(?:[^*]|\*(?!\/))*$/,
    quotedText: /"[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*'/,
    trivia: /(?:[ \t\f]|@blockComment)*/,
    urlText:
      /[uU][rR][lL]\((?:[ \t\f]*@quotedText@trivia(?:@openComment)?|(?:\\.|[^)"'\\])*)(?:\)|$)/,
    declarationPart:
      /(?:@quotedText|@blockComment|@urlText|[uU](?![rR][lL]\()|\\.|\/(?!\*)|[^uU{};"'/\\])/,
    tokenizer: {
      root: [
        { include: "@literals" },
        { include: "@atRuleStart" },
        [/\{/, "@brackets", "@block"],
        { include: "@selector" },
      ],
      block: [
        { include: "@literals" },
        [/\s+/, ""],
        [/;/, "delimiter"],
        [/\}/, "@brackets", "@pop"],
        [
          "--@identifier(?=@trivia(?::|@openComment))",
          "attribute.name",
          "@customValue",
        ],
        // コロンを含むセレクターで残りの行を何度も走査すると、長い行を編集中に表示が止まる。
        [
          "@identifier(?=@trivia(?::(?!:)(?:@declarationPart)*(?:[;}]|$)|@openComment))",
          "attribute.name",
          "@value",
        ],
        { include: "@atRuleStart" },
        [/./, { token: "@rematch", next: "@nestedSelector" }],
      ],
      nestedSelector: [
        { include: "@literals" },
        ["[@]@identifier", "@rematch", "@pop"],
        [/\{/, { token: "@brackets", switchTo: "@block" }],
        [/;/, "delimiter", "@pop"],
        [/(?=\})/, "@rematch", "@pop"],
        { include: "@selector" },
      ],
      atRuleStart: [
        ["[@]custom-selector(?!@identifier)", "keyword", "@customSelector"],
        ["[@]@identifier", "keyword", "@atRule"],
      ],
      atRule: [
        { include: "@ruleEnd" },
        { include: "@literals" },
        { include: "@numbers" },
        { include: "@urlStart" },
        { include: "@selector" },
      ],
      customSelector: [
        { include: "@ruleEnd" },
        { include: "@literals" },
        { include: "@selector" },
      ],
      ruleEnd: [
        [/\{/, { token: "@brackets", switchTo: "@block" }],
        { include: "@declarationEnd" },
      ],
      value: [{ include: "@ruleEnd" }, { include: "@valueComponents" }],
      customValue: [
        { include: "@declarationEnd" },
        { include: "@valueComponents" },
      ],
      declarationEnd: [
        [/;/, "delimiter", "@pop"],
        [/(?=\})/, "@rematch", "@pop"],
      ],
      valueComponents: [
        { include: "@literals" },
        { include: "@urlStart" },
        { include: "@numbers" },
        ["--@identifier", "variable"],
        ["@identifier", "attribute.value"],
        [/\(/, "@brackets", "@parenthesizedValue"],
        [/\[/, "@brackets", "@bracketedValue"],
        [/\{/, "@brackets", "@bracedValue"],
        [/[;:,]/, "delimiter"],
      ],
      parenthesizedValue: [
        [/\)/, "@brackets", "@pop"],
        { include: "@valueComponents" },
      ],
      bracketedValue: [
        [/\]/, "@brackets", "@pop"],
        { include: "@valueComponents" },
      ],
      bracedValue: [
        [/\}/, "@brackets", "@pop"],
        { include: "@valueComponents" },
      ],
      urlStart: [
        [
          /([uU][rR][lL])(\()/,
          ["attribute.value", { token: "@brackets", next: "@url" }],
        ],
      ],
      url: [
        [/\)/, "@brackets", "@pop"],
        [/["']/, { token: "@rematch", switchTo: "@parenthesizedValue" }],
        [/[^)"'\\]+|\\.?/, "string"],
      ],
      selector: [
        [":?--@identifier", "variable"],
        ["(?:[.#]|::?)?@identifier", "tag"],
        [/[&*]/, "tag"],
        [/[()[\]]/, "@brackets"],
        [/[>,+~<:=]/, "delimiter"],
      ],
      numbers: [
        [/#[\da-fA-F]+(?![\w-])/, "number.hex"],
        [/[+-]?(?:\d*\.)?\d+(?:[eE][+-]?\d+)?(?:[a-zA-Z]+|%)?/, "number"],
      ],
      literals: [[/\/\*/, "comment", "@comment"], { include: "@quotes" }],
      quotes: [
        [/"/, "string", "@doubleQuoted"],
        [/'/, "string", "@singleQuoted"],
      ],
      comment: [
        [/\*\//, "comment", "@pop"],
        [/[^*]+|\*/, "comment"],
      ],
      doubleQuoted: [
        [/"/, "string", "@pop"],
        [/[^"\\]+|\\.?/, "string"],
      ],
      singleQuoted: [
        [/'/, "string", "@pop"],
        [/[^'\\]+|\\.?/, "string"],
      ],
    },
  });
}
