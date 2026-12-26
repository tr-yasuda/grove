import {
  type editor,
  KeyCode,
  KeyMod,
  languages,
} from "monaco-editor/editor/editor.api.js";
import { tr } from "../../shared/ja.ts";
import { snippetPrefixBeforeCursor } from "./snippetText.ts";

export function registerSnippetCompletion(
  pane: editor.IStandaloneCodeEditor,
  model: editor.ITextModel,
  insertTexts: () => ReadonlyMap<string, string>,
) {
  let requested: languages.CompletionList | undefined;
  let versionBeforeExpansion: number | undefined;
  const undoListener = model.onDidChangeContent(({ isUndoing }) => {
    const previous = versionBeforeExpansion;
    if (!isUndoing || previous === undefined) return;
    // Monaco 0.58 can retain a snippet stop if Undo restores the model
    // without moving the cursor. Keep the stops when only a field was edited.
    queueMicrotask(() => {
      if (model.isDisposed() || model.getAlternativeVersionId() !== previous)
        return;
      versionBeforeExpansion = undefined;
      pane.trigger("grove.snippets", "leaveSnippet", undefined);
    });
  });
  const provider = languages.registerCompletionItemProvider(
    { language: model.getLanguageId(), scheme: model.uri.scheme },
    {
      provideCompletionItems(requestModel) {
        if (requestModel !== model) return;
        const result = requested;
        requested = undefined;
        return result;
      },
    },
  );
  const action = pane.addAction({
    id: "grove.file.snippetSuggestions",
    label: tr("定型コードの候補を表示", "Show snippet suggestions"),
    keybindings: [KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.Space],
    precondition: "editorTextFocus && !editorReadonly",
    run() {
      const selections = pane.getSelections();
      if (
        pane.inComposition ||
        selections?.length !== 1 ||
        !selections[0].isEmpty()
      )
        return;

      const position = selections[0].getPosition();
      const namePrefix = snippetPrefixBeforeCursor(
        model.getLineContent(position.lineNumber),
        position.column - 1,
      );
      if (!namePrefix) return;

      const range = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: position.column - namePrefix.length,
        endColumn: position.column,
      };
      const suggestions: languages.CompletionItem[] = [];
      for (const [name, insertText] of insertTexts()) {
        if (!name.startsWith(namePrefix)) continue;
        suggestions.push({
          label: { label: name, description: tr("定型コード", "Snippet") },
          kind: languages.CompletionItemKind.Snippet,
          insertText,
          insertTextRules:
            languages.CompletionItemInsertTextRule.InsertAsSnippet |
            languages.CompletionItemInsertTextRule.KeepWhitespace,
          preselect: name === namePrefix,
          range,
        });
      }
      if (!suggestions.length) return;

      pane.trigger("grove.snippets", "leaveSnippet", undefined);
      pane.trigger("grove.snippets", "hideSuggestWidget", undefined);
      versionBeforeExpansion = model.getAlternativeVersionId();
      requested = { suggestions };
      // The trigger calls the active language group synchronously. Keep the
      // request scoped to this command so ordinary typing cannot expand it.
      try {
        return pane.getAction("editor.action.triggerSuggest")?.run();
      } finally {
        requested = undefined;
      }
    },
  });

  return {
    dispose() {
      action.dispose();
      provider.dispose();
      undoListener.dispose();
    },
  };
}
