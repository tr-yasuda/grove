import type { languages as MonacoLanguages } from "monaco-editor/editor/editor.api.js";
import type { CodeColor, CodeSpan } from "./markdownCodeHighlights.ts";

const bundledLanguages = new Set([
  "cpp",
  "csharp",
  "css",
  "dart",
  "dockerfile",
  "elixir",
  "fsharp",
  "go",
  "graphql",
  "groovy",
  "hcl",
  "html",
  "ini",
  "java",
  "julia",
  "kotlin",
  "less",
  "lua",
  "mysql",
  "perl",
  "pgsql",
  "php",
  "postcss",
  "powershell",
  "protobuf",
  "python",
  "r",
  "ruby",
  "rust",
  "scala",
  "scss",
  "shell",
  "sql",
  "swift",
  "xml",
  "yaml",
]);

const languageAliases = new Map([
  ["js", "grove-js"],
  ["javascript", "grove-js"],
  ["ts", "grove-ts"],
  ["typescript", "grove-ts"],
  ["json", "grove-js"],
  ["jsonc", "grove-js"],
  ["bash", "shell"],
  ["sh", "shell"],
  ["zsh", "shell"],
  ["c", "cpp"],
  ["c++", "cpp"],
  ["c#", "csharp"],
  ["cs", "csharp"],
  ["f#", "fsharp"],
  ["fs", "fsharp"],
  ["golang", "go"],
  ["htm", "html"],
  ["kt", "kotlin"],
  ["postgresql", "pgsql"],
  ["ps1", "powershell"],
  ["proto", "protobuf"],
  ["py", "python"],
  ["rb", "ruby"],
  ["rs", "rust"],
  ["yml", "yaml"],
]);

export function codeLanguage(info: string): string | undefined {
  const name = info.trim().split(/\s+/, 1)[0].toLowerCase();
  return (
    languageAliases.get(name) ?? (bundledLanguages.has(name) ? name : undefined)
  );
}

function codeColor(type: string): CodeColor | undefined {
  if (/^attribute\.value\.(number|unit|hex)(?:\.|$)/.test(type))
    return "number";
  const category = type.split(".", 1)[0];
  switch (category) {
    case "comment":
    case "keyword":
    case "string":
    case "number":
    case "type":
      return category;
    case "regexp":
      return "string";
    case "annotation":
    case "attribute":
    case "tag":
      return "type";
    default:
      return undefined;
  }
}

type MonacoEditor = typeof import("monaco-editor/editor/editor.api.js").editor;
const preparedLanguages = new Map<string, Promise<string>>();
const previewHtml = "grove-preview-html";
const previewPhp = "grove-preview-php";
const phpHeredocLabel = /[A-Za-z_\u0080-\uFFFF][\w\u0080-\uFFFF]*/;

function registerPreviewGrammar(
  languages: typeof MonacoLanguages,
  id: typeof previewHtml | typeof previewPhp,
) {
  if (languages.getLanguages().some((language) => language.id === id)) return;
  languages.register({ id });
  languages.registerTokensProviderFactory(id, {
    async create() {
      const { language } =
        id === previewHtml
          ? await import("monaco-editor/languages/definitions/html/html.js")
          : await import("monaco-editor/languages/definitions/php/php.js");
      const tokenizer: typeof language.tokenizer = { ...language.tokenizer };
      // 行をまたぐコメントは、Monaco に埋め込み文法の状態を保持させる必要がある。
      for (const tag of ["script", "style"]) {
        const state = `${tag}AfterTypeEquals`;
        tokenizer[state] = [
          [
            /(["'])(?:application\/(?:ld\+)?json|[Jj][Ss][Oo][Nn])\1/,
            {
              token: "attribute.value",
              switchTo: `@${tag}WithCustomType.grove-js`,
            },
          ],
          ...tokenizer[state],
        ];
      }
      if (id === previewHtml) return { ...language, tokenizer };

      // PHP が生成する type は静的な言語名として消費せず、他の属性と同様に読む。
      for (const tag of ["script", "style"]) {
        tokenizer[tag + "AfterTypeEquals"].unshift([
          /"(?=[^"]*(?:<\?|$))|'(?=[^']*(?:<\?|$))/,
          { token: "@rematch", switchTo: "@" + tag },
        ]);
      }

      tokenizer.phpRoot = [
        [
          /[bB]?<<<[ \t]*(["']?)(@phpHeredocLabel)\1$/,
          { token: "string.heredoc.php", next: "@phpHeredoc.$2" },
        ],
        ...tokenizer.phpRoot,
      ];
      tokenizer.phpHeredoc = [
        [
          /^[ \t]*(@phpHeredocLabel)/,
          {
            cases: {
              "$1==$S2": { token: "string.heredoc.php", next: "@pop" },
              "@default": "string.heredoc.php",
            },
          },
        ],
        [/.+/, "string.heredoc.php"],
      ];

      // Monaco 0.58.0 は属性値を一括で読むため、値の途中で PHP に切り替わらない。
      tokenizer.quotedAttribute = [
        [/"/, "attribute.value.start", "@doubleQuotedAttribute"],
        [/'/, "attribute.value.start", "@singleQuotedAttribute"],
      ];
      for (const [state, quote] of [
        ["doubleQuotedAttribute", '"'],
        ["singleQuotedAttribute", "'"],
      ]) {
        tokenizer[state] = [
          [
            /<\?/,
            { token: "@rematch", switchTo: `@phpInSimpleState.${state}` },
          ],
          [new RegExp(quote), "attribute.value.end", "@pop"],
          [new RegExp(`[^${quote}<]+`), "attribute.value"],
          [/</, "attribute.value"],
        ];
      }
      for (const state of [
        "otherTag",
        "script",
        "style",
        "scriptWithCustomType",
        "styleWithCustomType",
      ]) {
        tokenizer[state] = [
          { include: "@quotedAttribute" },
          ...tokenizer[state].filter(
            (rule) => !Array.isArray(rule) || rule[1] !== "attribute.value",
          ),
        ];
      }
      return { ...language, tokenizer, phpHeredocLabel };
    },
  });
}

function prepareLanguage(editor: MonacoEditor, language: string) {
  let prepared = preparedLanguages.get(language);
  if (!prepared) {
    // tokenize は文法の読込を待たない。初回も色が付くよう空文字で文法だけを読み込む。
    prepared = editor.colorize("", language, {}).catch((error: unknown) => {
      preparedLanguages.delete(language);
      throw error;
    });
    preparedLanguages.set(language, prepared);
  }
  return prepared;
}

export async function codeSpans(
  text: string,
  language: string,
  limit: number,
  signal: AbortSignal,
): Promise<CodeSpan[]> {
  if (signal.aborted || limit <= 0 || !text.length) return [];
  await import("../editor/monaco.ts");
  const { editor, languages } =
    await import("monaco-editor/editor/editor.api.js");
  if (signal.aborted) return [];

  let grammar = language;
  if (language === "html" || language === "php") {
    const previewGrammar = language === "php" ? previewPhp : previewHtml;
    registerPreviewGrammar(languages, previewGrammar);
    grammar = previewGrammar;
    await Promise.all([
      prepareLanguage(editor, grammar),
      prepareLanguage(editor, "javascript"),
      prepareLanguage(editor, "css"),
      prepareLanguage(editor, "grove-js"),
    ]);
  } else {
    await prepareLanguage(editor, language);
  }
  if (signal.aborted) return [];

  const lines = text.split("\n");
  const spans: CodeSpan[] = [];
  let lineStart = 0;
  const tokenLines =
    language === "php"
      ? phpTokens(editor, text, lines)
      : editor.tokenize(text, grammar);
  for (const [line, tokens] of tokenLines.entries()) {
    const lineLength = lines[line].length;
    for (const [index, token] of tokens.entries()) {
      const color = codeColor(token.type);
      const end = tokens[index + 1]?.offset ?? lineLength;
      if (!color || token.offset >= end) continue;
      if (spans.length >= limit) return [];
      spans.push({
        from: lineStart + token.offset,
        to: lineStart + end,
        color,
      });
    }
    lineStart += lineLength + 1;
  }
  return spans;
}

// 開始タグのないコード例は PHP として読み、HTML に埋め込まれた開始タグはその位置から読む。
function phpTokens(editor: MonacoEditor, text: string, lines: string[]) {
  const start = text.trimStart();
  if (start.startsWith("<") && !start.startsWith("<<<"))
    return editor.tokenize(text, previewPhp);
  const fragment = editor.tokenize("<?php\n" + text, previewPhp).slice(1);
  if (!text.includes("<?")) return fragment;

  const mixed = editor.tokenize(text, previewPhp);
  let proseContinues = false;
  let matchingHtmlAttribute = false;
  let attributeEqualsOutsidePhpString = false;
  for (const [line, html] of mixed.entries()) {
    const php = fragment[line];
    const source = lines[line];
    if (!source) continue;
    const proseFromPriorLine = proseContinues;
    const firstTextOffset = source.length - source.trimStart().length;
    const firstTextToken = php.find(({ offset }) => offset >= firstTextOffset);
    const startsWithIdentifier =
      firstTextToken?.offset === firstTextOffset &&
      firstTextToken.type === "identifier.php";
    function proseQuote(index: number): boolean {
      if (!index) return proseFromPriorLine;
      const preceding = php[index - 1];
      const offset = php[index].offset;
      // PHP の識別子の後ろに続く文字列には演算子が要る。yield と from は改行を挟める。
      if (
        startsWithIdentifier &&
        /^(?!from\b)[a-z_]\w*[ \t]+(?!(?:and|or|xor|instanceof)\b)(?:[a-z_]\w*[ \t]+)*$/i.test(
          source.slice(firstTextOffset, offset),
        )
      )
        return true;
      // PHP では b'...' も文字列になる。
      return (
        preceding.type === "identifier.php" &&
        /^'\p{L}/u.test(source.slice(offset)) &&
        !/^b$/i.test(source.slice(preceding.offset, offset)) &&
        !php.slice(0, index).some(({ type }) => type === "keyword.php")
      );
    }
    // Monaco は行をまたぐ文字列を次の行ではオフセット 0 から返す。
    const last = php.at(-1);
    proseContinues = last?.type === "string.php" && proseQuote(php.length - 1);
    let index = 0;
    for (const token of html) {
      if (token.type === "attribute.value.end") {
        matchingHtmlAttribute = false;
        continue;
      }
      const opensAttribute = token.type === "attribute.value.start";
      const assignsAttribute =
        token.type === "delimiter" && source[token.offset] === "=";
      const opensPhp =
        token.type === "metatag.php" && source.startsWith("<?", token.offset);
      if (!assignsAttribute && !opensAttribute && !opensPhp) continue;
      while (php[index + 1]?.offset <= token.offset) index++;
      const { type, offset } = php[index];
      if (assignsAttribute) {
        attributeEqualsOutsidePhpString = type === "delimiter.php";
        continue;
      }
      if (opensAttribute) {
        // 継続中の PHP 文字列と行頭の属性引用符は同じオフセットになるため、属性の = も照合する。
        matchingHtmlAttribute =
          attributeEqualsOutsidePhpString &&
          type === "string.php" &&
          offset === token.offset;
        attributeEqualsOutsidePhpString = false;
        continue;
      }
      if (type === "string.heredoc.php") continue;
      const color = codeColor(type);
      if (color === "comment") {
        const beforeComment = source.slice(0, offset);
        const comment = source.slice(offset);
        if (
          !/\bhttps?:$/i.test(beforeComment) ||
          !/^\/\/[^/\s<]+/.test(comment)
        )
          continue;
      }
      if (color === "string" && !matchingHtmlAttribute && !proseQuote(index))
        continue;
      return mixed;
    }
  }
  return fragment;
}
