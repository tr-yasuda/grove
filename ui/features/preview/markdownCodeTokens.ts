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
const previewPhp = "grove-preview-php";

function registerPreviewPhp(languages: typeof MonacoLanguages) {
  if (languages.getLanguages().some(({ id }) => id === previewPhp)) return;
  languages.register({ id: previewPhp });
  languages.registerTokensProviderFactory(previewPhp, {
    async create() {
      const { language } =
        await import("monaco-editor/languages/definitions/php/php.js");
      const tokenizer: typeof language.tokenizer = { ...language.tokenizer };
      // Monaco 0.58.0 は属性値を一括で読むため、値の途中で PHP に切り替わらない。
      tokenizer.quotedAttribute = [
        [/"/, "attribute.value", "@doubleQuotedAttribute"],
        [/'/, "attribute.value", "@singleQuotedAttribute"],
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
          [new RegExp(quote), "attribute.value", "@pop"],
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
      return { ...language, tokenizer };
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

  if (language === "php") registerPreviewPhp(languages);
  if (language === "html" || language === "php") {
    await Promise.all([
      prepareLanguage(editor, language === "php" ? previewPhp : language),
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
  function append(type: string, from: number, to: number) {
    const color = codeColor(type);
    if (!color || from >= to) return true;
    if (spans.length >= limit) return false;
    spans.push({ from, to, color });
    return true;
  }
  let lineStart = 0;
  const tokenLines =
    language === "php"
      ? phpTokens(editor, text, lines)
      : editor.tokenize(text, language);
  for (const [line, tokens] of tokenLines.entries()) {
    const lineLength = lines[line].length;
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index];
      // JSON の文法は JSON ファイルを開くまで未登録。埋め込み部分も単独の JSON 例と同じ文法にそろえる。
      if (
        token.language === "json" ||
        token.language === "application/ld+json"
      ) {
        while (tokens[index + 1]?.language === token.language) index++;
        const start = token.offset;
        const fragment = lines[line].slice(start, tokens[index + 1]?.offset);
        const [embedded] = editor.tokenize(fragment, "grove-js");
        for (const [i, part] of embedded.entries()) {
          const end = embedded[i + 1]?.offset ?? fragment.length;
          if (
            !append(
              part.type,
              lineStart + start + part.offset,
              lineStart + start + end,
            )
          )
            return [];
        }
        continue;
      }
      const end = tokens[index + 1]?.offset ?? lineLength;
      if (!append(token.type, lineStart + token.offset, lineStart + end))
        return [];
    }
    lineStart += lineLength + 1;
  }
  return spans;
}

// 開始タグのないコード例は PHP として読み、HTML に埋め込まれた開始タグはその位置から読む。
function phpTokens(editor: MonacoEditor, text: string, lines: string[]) {
  if (text.trimStart().startsWith("<"))
    return editor.tokenize(text, previewPhp);
  const fragment = editor.tokenize("<?php\n" + text, previewPhp).slice(1);
  if (!text.includes("<?")) return fragment;

  const mixed = editor.tokenize(text, previewPhp);
  for (const [line, html] of mixed.entries()) {
    const php = fragment[line];
    const source = lines[line];
    let index = 0;
    for (const [tag, token] of html.entries()) {
      if (
        token.type !== "metatag.php" ||
        !source.startsWith("<?", token.offset)
      )
        continue;
      while (php[index + 1]?.offset <= token.offset) index++;
      const { type, offset } = php[index];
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
      if (color === "string") {
        // 断片として読むと HTML の属性値も PHP の文字列になる。開始位置で区別する。
        const attribute = html[tag - 1];
        if (
          attribute?.type === "attribute.value" &&
          attribute.offset === offset
        )
          return mixed;

        const preceding = php[index - 1];
        // PHP では b'...' も文字列になる。
        const apostropheInWord =
          preceding?.type === "identifier.php" &&
          /^'\p{L}/u.test(source.slice(offset)) &&
          !/^b$/i.test(source.slice(preceding.offset, offset)) &&
          !php.slice(0, index).some(({ type }) => type === "keyword.php");
        if (!apostropheInWord) continue;
      }
      return mixed;
    }
  }
  return fragment;
}
