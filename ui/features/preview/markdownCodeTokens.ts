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
  const { editor } = await import("monaco-editor/editor/editor.api.js");
  if (signal.aborted) return [];

  if (language === "html" || language === "php") {
    await Promise.all([
      prepareLanguage(editor, language),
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

// Monaco は PHP 開始タグまでを HTML、引用符で囲まれた属性全体を単一の値として読む。
function phpTokens(editor: MonacoEditor, text: string, lines: string[]) {
  const fragment = text.trimStart().startsWith("<")
    ? undefined
    : editor.tokenize("<?php\n" + text, "php").slice(1);
  if (!text.includes("<?")) return fragment ?? editor.tokenize(text, "php");
  const mixed = editor.tokenize(text, "php");
  const masked = lines.slice();
  let useHtml = !fragment;
  let changed = false;
  for (const [line, html] of mixed.entries()) {
    const php = fragment?.[line] ?? [];
    const source = lines[line];
    let index = 0;
    let attribute = 0;
    let chars: string[] | undefined;
    for (const tag of source.matchAll(/<\?/g)) {
      while (php[index + 1]?.offset <= tag.index) index++;
      while (html[attribute + 1]?.offset <= tag.index) attribute++;
      const token = html[attribute];
      const color = codeColor(php[index]?.type ?? "");
      const quoted = token?.type.startsWith("attribute.value");
      if (
        !useHtml &&
        (color === "comment" ||
          (color === "string" &&
            (!quoted || php[index].offset !== token.offset)))
      )
        continue;
      useHtml = true;
      if (!quoted) continue;
      // 解析用のコピーだけで属性の引用符を空白に替え、原稿上の位置を保つ。
      chars ??= source.split("");
      chars[token.offset] = " ";
      chars[(html[attribute + 1]?.offset ?? source.length) - 1] = " ";
    }
    if (chars) {
      masked[line] = chars.join("");
      changed = true;
    }
  }
  if (fragment && !useHtml) return fragment;
  return changed ? editor.tokenize(masked.join("\n"), "php") : mixed;
}
