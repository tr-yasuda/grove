import {
  editor,
  languages,
  MarkerSeverity,
  type CancellationToken,
  type IPosition,
  type IDisposable,
  type IRange,
} from "monaco-editor/editor/editor.api.js";
import type {
  Feature,
  LanguageResult,
  Range,
  SupportedFeature,
} from "../../../src/modules/lsp/contracts.ts";

const MARKER_OWNER = "grove.languageServer";

export function editorRange({ start, end }: Range): IRange {
  return {
    startLineNumber: start.line + 1,
    startColumn: start.character + 1,
    endLineNumber: end.line + 1,
    endColumn: end.character + 1,
  };
}

export function markLanguageProblems(
  model: editor.ITextModel,
  issues: { range: Range; severity: number; message: string }[],
) {
  if (model.isDisposed()) return;
  const severities = [
    MarkerSeverity.Error,
    MarkerSeverity.Warning,
    MarkerSeverity.Info,
    MarkerSeverity.Hint,
  ];
  editor.setModelMarkers(
    model,
    MARKER_OWNER,
    issues.map((issue) => ({
      ...editorRange(issue.range),
      severity: severities[issue.severity - 1] ?? MarkerSeverity.Error,
      message: issue.message,
    })),
  );
}

export function bindLanguageProviders(
  model: editor.ITextModel,
  features: readonly SupportedFeature[],
  query: (
    feature: Feature,
    position: IPosition,
    signal: CancellationToken,
  ) => Promise<LanguageResult>,
) {
  const selector = {
    language: model.getLanguageId(),
    scheme: model.uri.scheme,
  };
  const providers: IDisposable[] = [];
  if (features.includes("completion")) {
    providers.push(
      languages.registerCompletionItemProvider(selector, {
        async provideCompletionItems(requestModel, position, _context, signal) {
          if (requestModel !== model || signal.isCancellationRequested) return;
          const result = await query("completion", position, signal);
          if (result.kind !== "completion" || signal.isCancellationRequested)
            return;
          const word = model.getWordUntilPosition(position);
          return {
            suggestions: result.items.map((item) => ({
              label: item.label,
              detail: item.detail,
              kind: languages.CompletionItemKind.Text,
              insertText: item.text,
              ...(item.suggestAgain && {
                command: { id: "editor.action.triggerSuggest", title: "" },
              }),

              insertTextRules:
                languages.CompletionItemInsertTextRule.KeepWhitespace |
                (item.snippet
                  ? languages.CompletionItemInsertTextRule.InsertAsSnippet
                  : 0),
              range: item.range
                ? editorRange(item.range)
                : {
                    startLineNumber: position.lineNumber,
                    endLineNumber: position.lineNumber,
                    startColumn: word.startColumn,
                    endColumn: position.column,
                  },
            })),
          };
        },
      }),
    );
  }
  if (features.includes("hover")) {
    providers.push(
      languages.registerHoverProvider(selector, {
        async provideHover(requestModel, position, signal) {
          if (requestModel !== model || signal.isCancellationRequested) return;
          const result = await query("hover", position, signal);
          if (
            result.kind !== "hover" ||
            !result.text ||
            signal.isCancellationRequested
          )
            return;
          const plain = result.text.replace(/[\\`*{}_[\]()<>#+.!|~-]/g, "\\$&");
          return {
            contents: [{ value: plain, isTrusted: false, supportHtml: false }],
          };
        },
      }),
    );
  }
  return () => providers.forEach((provider) => provider.dispose());
}
