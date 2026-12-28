import {
  type editor,
  KeyCode,
  KeyMod,
  languages,
} from "monaco-editor/editor/editor.api.js";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { analyzeConfiguredProject, untilAbort } from "./symbolProjectClient.ts";
import { PROJECT_UTF16_LIMIT } from "./symbolProjectProtocol.ts";
import { isSymbolSource, pathsWithCaseConflicts } from "./symbolSourcePath.ts";

const JSX_COMPLETION_TIMEOUT_MS = 8_000;

export function registerReactPropsCompletion(
  pane: editor.IStandaloneCodeEditor,
  model: editor.ITextModel,
  session: string,
  path: string,
  files: readonly string[] | undefined,
) {
  if (!files || !/\.[jt]sx$/i.test(path)) return;
  const findConflicts = (paths: readonly string[]) =>
    pathsWithCaseConflicts([
      ...new Set([path, ...paths.filter(isSymbolSource)]),
    ]);
  let projectFiles = files;
  let conflictingPaths = findConflicts(files);
  if (conflictingPaths.has(path)) return;

  const lifetime = new AbortController();
  let manualRequest = false;
  let activeCompletion:
    | { controller: AbortController; published: boolean }
    | undefined;
  function hasSingleCaret() {
    const selections = pane.getSelections();
    return selections?.length === 1 && selections[0].isEmpty();
  }
  function dismissProps() {
    const completion = activeCompletion;
    activeCompletion = undefined;
    if (!completion) return;
    completion.controller.abort();
    if (!completion.published) return;
    // hideSuggestWidget requires a visible widget, but Monaco can still be
    // waiting for other providers after JSX props have been returned.
    pane
      .getContribution<
        editor.IEditorContribution & { cancelSuggestWidget(): void }
      >("editor.contrib.suggestController")
      ?.cancelSuggestWidget();
  }
  const selection = pane.onDidChangeCursorSelection(() => {
    if (!hasSingleCaret()) dismissProps();
  });
  const composition = pane.onDidCompositionStart(dismissProps);

  const provider = languages.registerCompletionItemProvider(
    { language: model.getLanguageId(), scheme: model.uri.scheme },
    {
      async provideCompletionItems(requestModel, position, _context, token) {
        if (
          requestModel !== model ||
          !manualRequest ||
          token.isCancellationRequested ||
          conflictingPaths.has(path)
        )
          return;

        const version = model.getVersionId();
        const text = model.getValue();
        if (text.length > PROJECT_UTF16_LIMIT) return;
        const offset = model.getOffsetAt(position);
        const word = model.getWordUntilPosition(position);
        const preceding = text.slice(0, offset - word.word.length).trimEnd();
        if (
          preceding.endsWith(".") ||
          preceding.endsWith("<") ||
          !preceding.includes("<")
        )
          return;

        const completion = {
          controller: new AbortController(),
          published: false,
        };
        activeCompletion = completion;
        const cancellation = token.onCancellationRequested(() =>
          completion.controller.abort(),
        );
        const signal = AbortSignal.any([
          lifetime.signal,
          completion.controller.signal,
          AbortSignal.timeout(JSX_COMPLETION_TIMEOUT_MS),
        ]);
        try {
          const result = await analyzeConfiguredProject(
            session,
            {
              lookup: "jsxAttributes",
              path,
              files: projectFiles,
              text,
              offset,
              conflictingPaths,
            },
            signal,
            (sourcePath) => call("readSymbolSource", session, sourcePath),
          );
          if (result.status !== "jsxAttributes" || !result.versions.length)
            return;
          const verified = await untilAbort(
            call(
              "verifySymbolProject",
              session,
              result.versions,
              result.sources,
              result.missingSources,
            ),
            signal,
          );
          if (
            signal.aborted ||
            model.isDisposed() ||
            model.getVersionId() !== version ||
            !pane.getPosition()?.equals(position) ||
            !hasSingleCaret() ||
            pane.inComposition
          )
            return;
          if (verified.added.length || verified.removed.length) {
            const updated = new Set(projectFiles);
            for (const file of verified.removed) updated.delete(file);
            for (const file of verified.added) updated.add(file);
            projectFiles = [...updated];
            conflictingPaths = findConflicts(projectFiles);
          }
          if (!verified.current || !result.completions.length) return;

          const word = model.getWordAtPosition(position);
          const suggestions = result.completions.map(
            ({ name, detail, documentation, replacementSpan, sortText }) => {
              const start = replacementSpan
                ? model.getPositionAt(replacementSpan.start)
                : {
                    ...position,
                    column: word?.startColumn ?? position.column,
                  };
              const end = replacementSpan
                ? model.getPositionAt(
                    replacementSpan.start + replacementSpan.length,
                  )
                : { ...position, column: word?.endColumn ?? position.column };
              return {
                kind: languages.CompletionItemKind.Property,
                label: name,
                detail,
                documentation,
                insertText: name,
                sortText,
                range: {
                  startLineNumber: start.lineNumber,
                  startColumn: start.column,
                  endLineNumber: end.lineNumber,
                  endColumn: end.column,
                },
              };
            },
          );
          completion.published = true;
          return { suggestions };
        } catch {
          return;
        } finally {
          cancellation.dispose();
          if (activeCompletion === completion && !completion.published)
            activeCompletion = undefined;
        }
      },
    },
  );
  const control = navigator.userAgent.includes("Macintosh")
    ? KeyMod.WinCtrl
    : KeyMod.CtrlCmd;
  const action = pane.addAction({
    id: "grove.file.jsxSuggestions",
    label: tr("JSX の属性候補を表示", "Show JSX attribute suggestions"),
    keybindings: [control | KeyCode.Space],
    precondition: "editorTextFocus && !editorReadonly && !suggestWidgetVisible",
    run() {
      dismissProps();
      manualRequest = !pane.inComposition && hasSingleCaret();
      // Monaco invokes the active provider group synchronously when triggered.
      try {
        return pane.getAction("editor.action.triggerSuggest")?.run();
      } finally {
        manualRequest = false;
      }
    },
  });
  return () => {
    lifetime.abort();
    selection.dispose();
    composition.dispose();
    action.dispose();
    provider.dispose();
  };
}
