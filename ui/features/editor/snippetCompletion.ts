import {
  editor,
  KeyCode,
  KeyMod,
  languages,
} from "monaco-editor/editor/editor.api.js";
import { tr } from "../../shared/ja.ts";
import { groovySnippets } from "./groovySnippets.ts";
import {
  snippetExample,
  snippetPrefixBeforeCursor,
  toMonacoSnippet,
} from "./snippetText.ts";

export function registerSnippetCompletion(
  pane: editor.IStandaloneCodeEditor,
  model: editor.ITextModel,
  insertTexts: () => ReadonlyMap<string, string> | undefined,
  readInsertTexts: () => Promise<ReadonlyMap<string, string> | undefined>,
) {
  const isGroovy = model.getLanguageId() === "groovy";
  let requested: languages.CompletionList | undefined;
  let versionBeforeExpansion: number | undefined;
  let groovyContextVersion = 0;
  let activeBuiltInList: languages.CompletionList | undefined;

  function invalidateGroovyContext() {
    groovyContextVersion++;
    if (!activeBuiltInList) return;
    activeBuiltInList = undefined;
    // Monaco can keep an explicitly opened list after the typed prefix
    // no longer matches, so Enter or Tab can still accept an old candidate.
    pane.trigger("grove.snippets", "hideSuggestWidget", undefined);
  }

  function forgetPendingGroovyRequest() {
    groovyContextVersion++;
  }

  const contextListeners = isGroovy
    ? [
        pane.onKeyDown((event) => {
          if (event.keyCode === KeyCode.Escape) forgetPendingGroovyRequest();
        }),
        pane.onDidBlurEditorWidget(forgetPendingGroovyRequest),
        pane.onDidChangeCursorSelection(invalidateGroovyContext),
        pane.onDidCompositionStart(invalidateGroovyContext),
        pane.onDidChangeModel(invalidateGroovyContext),
      ]
    : [];

  const contentListener = model.onDidChangeContent(({ isUndoing }) => {
    if (isGroovy) invalidateGroovyContext();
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
    contextMenuGroupId: isGroovy ? "1_modification" : undefined,
    async run() {
      const selections = pane.getSelections();
      if (
        pane.inComposition ||
        selections?.length !== 1 ||
        !selections[0].isEmpty()
      )
        return;

      const position = selections[0].getPosition();
      const line = model.getLineContent(position.lineNumber);
      const cursorOffset = position.column - 1;
      const namePrefix = snippetPrefixBeforeCursor(line, cursorOffset) ?? "";
      const prefixStart = cursorOffset - namePrefix.length;
      if (!isGroovy && !namePrefix) return;
      let registered = insertTexts();
      if (!registered) return;

      if (isGroovy) {
        pane.focus();
        invalidateGroovyContext();
        const requestVersion = groovyContextVersion;
        try {
          registered = await readInsertTexts();
        } catch {
          return;
        }
        if (
          !registered ||
          requestVersion !== groovyContextVersion ||
          !pane.hasTextFocus() ||
          pane.getOption(editor.EditorOption.readOnly)
        )
          return;
      }

      const range = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: prefixStart + 1,
        endColumn: position.column,
      };
      const suggestions: languages.CompletionItem[] = [];
      for (const [name, insertText] of registered) {
        if (!namePrefix || !name.startsWith(namePrefix)) continue;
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
      const registeredCount = suggestions.length;
      if (
        isGroovy &&
        /^[ \t]*$/.test(line.slice(0, prefixStart)) &&
        /^[ \t]*$/.test(line.slice(cursorOffset))
      ) {
        for (const { name, purpose, body } of groovySnippets) {
          if (registered.has(name) || !name.startsWith(namePrefix)) continue;
          suggestions.push({
            label: { label: name, description: purpose },
            documentation: {
              value: "```groovy\n" + snippetExample(body) + "\n```",
            },
            kind: languages.CompletionItemKind.Snippet,
            insertText: toMonacoSnippet(body),
            insertTextRules:
              languages.CompletionItemInsertTextRule.InsertAsSnippet,
            preselect: name === namePrefix,
            range,
          });
        }
      }
      if (!suggestions.length) return;

      pane.trigger("grove.snippets", "leaveSnippet", undefined);
      pane.trigger("grove.snippets", "hideSuggestWidget", undefined);
      versionBeforeExpansion = model.getAlternativeVersionId();
      const list: languages.CompletionList = { suggestions };
      if (suggestions.length > registeredCount) {
        activeBuiltInList = list;
        list.dispose = () => {
          if (activeBuiltInList === list) activeBuiltInList = undefined;
        };
      }
      requested = list;
      // The trigger calls the active language group synchronously. Keep the
      // request scoped to this command so ordinary typing cannot expand it.
      try {
        return pane.getAction("editor.action.triggerSuggest")?.run();
      } finally {
        requested?.dispose?.();
        requested = undefined;
      }
    },
  });

  return {
    dispose() {
      action.dispose();
      provider.dispose();
      invalidateGroovyContext();
      contentListener.dispose();
      for (const listener of contextListeners) listener.dispose();
    },
  };
}
