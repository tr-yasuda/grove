import { parse } from "@babel/parser";
import {
  flattenDiagnosticMessageText,
  typescript as ts,
} from "monaco-editor/languages/features/typescript/lib/typescriptServices.js";

const MAX_SNIPPET_SUGGESTIONS = 60;
const MAX_SNIPPET_DIAGNOSTICS = 30;

type SnippetAnalysis = {
  suggestions: { label: string; from: number; to: number; text: string }[];
  diagnostics: { message: string; from: number; to: number }[];
};

// TypeScript は非公開フィールドや JSDoc タグの置換範囲を省くことがある。
function nameSpan(text: string, offset: number) {
  const names = /#?[\p{ID_Continue}$\u200c\u200d]+|#/gu;
  names.lastIndex = text.lastIndexOf("\n", offset - 1) + 1;
  for (const match of text.matchAll(names)) {
    if (match.index > offset) break;
    const length = match[0].length;
    if (match.index + length >= offset) return { start: match.index, length };
  }
}

// TypeScript の構文診断には初期値のない const やループ外の break が含まれない。
function parserDiagnostics(
  language: "js" | "ts",
  text: string,
): SnippetAnalysis["diagnostics"] {
  try {
    const file = parse(text, {
      sourceType: "unambiguous",
      plugins:
        language === "ts"
          ? ["typescript", "decorators-legacy", "decoratorAutoAccessors"]
          : ["decorators", "decoratorAutoAccessors"],
      errorRecovery: true,
      attachComment: false,
      allowUndeclaredExports: true,
    });
    return (file.errors ?? [])
      .slice(0, MAX_SNIPPET_DIAGNOSTICS)
      .map(({ message, pos }) => ({
        message: message.replace(/ \(\d+:\d+\)$/, ""),
        from: pos,
        to: pos,
      }));
  } catch (error) {
    if (
      !(error instanceof SyntaxError) ||
      !("pos" in error) ||
      typeof error.pos !== "number"
    )
      throw error;
    return [
      {
        message: error.message.replace(/ \(\d+:\d+\)$/, ""),
        from: error.pos,
        to: error.pos,
      },
    ];
  }
}

export async function analyzeSnippet(
  language: "js" | "ts",
  text: string,
  offset: number,
): Promise<SnippetAnalysis> {
  const sourceName = `/snippet.${language}`;
  const snapshot = ts.ScriptSnapshot.fromString(text);
  const service = ts.createLanguageService({
    getCompilationSettings: () => ({
      allowJs: true,
      target: ts.ScriptTarget.Latest,
      noLib: true,
      noResolve: true,
      types: [],
    }),
    getCurrentDirectory: () => "/",
    getDefaultLibFileName: () => "",
    getScriptFileNames: () => [sourceName],
    getProjectVersion: () => "1",
    getScriptVersion: () => "1",
    getScriptSnapshot: (path) => (path === sourceName ? snapshot : undefined),
    fileExists: (path) => path === sourceName,
    readFile: (path) => (path === sourceName ? text : undefined),
    useCaseSensitiveFileNames: () => true,
  });
  try {
    const info =
      Number.isInteger(offset) && offset >= 0 && offset <= text.length
        ? service.getCompletionsAtPosition(sourceName, offset, {})
        : undefined;
    const suggestions: SnippetAnalysis["suggestions"] = [];
    const fallback =
      info?.optionalReplacementSpan ??
      (info ? nameSpan(text, offset) : undefined);
    for (const entry of info?.entries ?? []) {
      // JavaScript completions marked "warning" can be undeclared names from the text.
      if (entry.kind === "warning" || entry.hasAction) continue;
      // 引用符やエスケープを要するプロパティ名はそのまま挿入できない。
      if (
        !/^#?[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*$/u.test(entry.name)
      )
        continue;
      const span = entry.replacementSpan ?? fallback;
      const from = span?.start ?? offset;
      const to = from + (span?.length ?? 0);
      if (from < 0 || from > offset || to < offset || to > text.length)
        continue;
      const prefix = text.slice(from, offset).toLowerCase();
      if (!entry.name.toLowerCase().startsWith(prefix)) continue;
      suggestions.push({
        label: entry.name,
        from,
        to,
        text: entry.name,
      });
      if (suggestions.length === MAX_SNIPPET_SUGGESTIONS) break;
    }

    const diagnostics: SnippetAnalysis["diagnostics"] = [];
    for (const diagnostic of service.getSyntacticDiagnostics(sourceName)) {
      const { start, length, messageText } = diagnostic;
      if (start === undefined || length === undefined) continue;
      const end = start + length;
      if (start < 0 || length < 0 || end > text.length) continue;
      diagnostics.push({
        message: flattenDiagnosticMessageText(messageText, "\n"),
        from: start,
        to: end,
      });
      if (diagnostics.length === MAX_SNIPPET_DIAGNOSTICS) break;
    }
    if (!diagnostics.length)
      return { suggestions, diagnostics: parserDiagnostics(language, text) };
    return { suggestions, diagnostics };
  } finally {
    service.dispose();
  }
}
