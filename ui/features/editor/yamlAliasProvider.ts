import {
  type editor,
  languages,
  Range,
} from "monaco-editor/editor/editor.api.js";
import { tr } from "../../shared/ja.ts";
import AliasWorker from "./yamlAliasCompletion.worker.ts?worker";
import type { YamlAliasCompletion } from "./yamlAliasCompletion.ts";
import { MAX_YAML_COMPLETION_CODE_UNITS } from "./yamlAliasLimit.ts";

// Markdown の補完と同じく、入力を止めてから遅れて届く候補は破棄する。
const completionTimeoutMs = 3000;

function requestAliases(text: string, cursor: number, signal: AbortSignal) {
  return new Promise<YamlAliasCompletion | undefined>((resolve) => {
    const worker = new AliasWorker();
    function stop() {
      finish();
    }
    function finish(result?: YamlAliasCompletion) {
      signal.removeEventListener("abort", stop);
      worker.terminate();
      resolve(result);
    }
    signal.addEventListener("abort", stop, { once: true });
    worker.onmessage = ({
      data,
    }: MessageEvent<YamlAliasCompletion | undefined>) => finish(data);
    worker.onerror = worker.onmessageerror = stop;
    worker.postMessage({ text, cursor });
  });
}

export function registerYamlAliasCompletion(
  pane: editor.IStandaloneCodeEditor,
  model: editor.ITextModel,
) {
  let pending: AbortController | undefined;
  function dismiss() {
    if (!pending) return;
    pending.abort();
    pending = undefined;
    pane.trigger("grove.yaml", "hideSuggestWidget", undefined);
  }
  function ready() {
    const selections = pane.getSelections();
    return (
      pane.getModel() === model &&
      !pane.inComposition &&
      pane.hasTextFocus() &&
      selections?.length === 1 &&
      selections[0].isEmpty()
    );
  }
  const provider = languages.registerCompletionItemProvider(
    { language: model.getLanguageId(), scheme: model.uri.scheme },
    {
      triggerCharacters: ["*"],
      async provideCompletionItems(current, position, _context, token) {
        if (
          current !== model ||
          token.isCancellationRequested ||
          !ready() ||
          model.getValueLength() > MAX_YAML_COMPLETION_CODE_UNITS
        )
          return;
        if (
          !/\*[^* \t\r\n[\]{},]*$/u.test(
            model
              .getLineContent(position.lineNumber)
              .slice(0, position.column - 1),
          )
        )
          return;
        pending?.abort();
        const controller = new AbortController();
        pending = controller;
        const cancellation = token.onCancellationRequested(() =>
          controller.abort(),
        );
        const version = model.getVersionId();
        const signal = AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(completionTimeoutMs),
        ]);
        let published = false;
        try {
          const result = await requestAliases(
            model.getValue(),
            model.getOffsetAt(position),
            signal,
          );
          if (
            !result?.names.length ||
            signal.aborted ||
            model.isDisposed() ||
            model.getVersionId() !== version ||
            !ready() ||
            !pane.getPosition()?.equals(position)
          )
            return;
          const range = Range.fromPositions(
            model.getPositionAt(result.start),
            model.getPositionAt(result.end),
          );
          published = true;
          return {
            suggestions: result.names.map(({ name, offset }, index) => {
              const line = model.getPositionAt(offset).lineNumber;
              return {
                label: "*" + name,
                insertText: name,
                filterText: name,
                range,
                kind: languages.CompletionItemKind.Reference,
                sortText: String(index).padStart(6, "0"),
                detail: tr(
                  `YAML アンカー・${line} 行目`,
                  `YAML anchor · line ${line}`,
                ),
              };
            }),
            dispose() {
              if (pending === controller) pending = undefined;
            },
          };
        } catch {
          return;
        } finally {
          cancellation.dispose();
          if (!published && pending === controller) pending = undefined;
        }
      },
    },
  );
  const listeners = [
    provider,
    pane.onDidCompositionStart(dismiss),
    pane.onDidBlurEditorWidget(dismiss),
    pane.onDidChangeModel(dismiss),
    pane.onDidChangeModelContent(dismiss),
    pane.onDidChangeCursorSelection(() => {
      if (pending && !ready()) dismiss();
    }),
  ];
  return () => {
    dismiss();
    for (const listener of listeners) listener.dispose();
  };
}
