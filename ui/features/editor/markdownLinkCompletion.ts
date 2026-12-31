import {
  type editor,
  KeyCode,
  KeyMod,
  languages,
  Range,
} from "monaco-editor/editor/editor.api.js";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import LinkWorker from "./markdownLink.worker.ts?worker";
import type { LinkReply } from "./markdownLink.worker.ts";
import type {
  LinkRequest,
  LinkSuggestions,
} from "./markdownLinkSuggestions.ts";

// Match the contents editor's analysis limit and allow one UTF-8 document of up to 512 KiB.
const maxDocumentLength = 512 * 1024;
const maxTargetBytes = 512 * 1024;
// A late menu interrupts the next edit. Stop the isolated parser even when it cannot yield.
const completionTimeoutMs = 3000;
export function requestMarkdownLinks(
  request: LinkRequest,
  session: string,
  signal: AbortSignal,
) {
  return new Promise<LinkSuggestions | undefined>((resolve) => {
    if (signal.aborted) return resolve(undefined);
    const worker = new LinkWorker();
    function abort() {
      finish();
    }
    function finish(result?: LinkSuggestions) {
      signal.removeEventListener("abort", abort);
      worker.terminate();
      resolve(result);
    }
    signal.addEventListener("abort", abort, { once: true });
    worker.onerror = abort;
    worker.onmessageerror = abort;
    worker.onmessage = async ({ data }: MessageEvent<LinkReply>) => {
      if (signal.aborted) return;
      if (data.kind === "done") return finish(data.result);
      if (
        !request.files.includes(data.path) ||
        !/\.(md|markdown)$/i.test(data.path)
      )
        return abort();
      const text = await call("read", session, data.path, maxTargetBytes).catch(
        () => undefined,
      );
      if (!signal.aborted) worker.postMessage(text);
    };
    worker.postMessage(request);
  });
}

export function registerMarkdownLinkCompletion(
  pane: editor.IStandaloneCodeEditor,
  model: editor.ITextModel,
  session: string,
  path: string,
  files: readonly string[],
) {
  let manual = false;
  let pending: AbortController | undefined;
  function singleCaret() {
    const selections = pane.getSelections();
    return selections?.length === 1 && selections[0].isEmpty();
  }
  function dismiss() {
    if (!pending) return;
    pending.abort();
    pending = undefined;
    pane.trigger("grove.markdown", "hideSuggestWidget", undefined);
  }
  const provider = languages.registerCompletionItemProvider(
    { language: model.getLanguageId(), scheme: model.uri.scheme },
    {
      async provideCompletionItems(current, position, _context, token) {
        if (
          !manual ||
          model !== current ||
          model.getValueLength() > maxDocumentLength ||
          token.isCancellationRequested
        )
          return;
        const controller = new AbortController();
        pending = controller;
        const cancellation = token.onCancellationRequested(() =>
          controller.abort(),
        );
        const signal = AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(completionTimeoutMs),
        ]);
        const version = model.getVersionId();
        let published = false;
        try {
          const result = await requestMarkdownLinks(
            {
              source: model.getValue(),
              offset: model.getOffsetAt(position),
              path,
              files,
            },
            session,
            signal,
          );
          if (
            !result ||
            !result.items.length ||
            signal.aborted ||
            model.isDisposed() ||
            model.getVersionId() !== version ||
            pane.getModel() !== model ||
            pane.inComposition ||
            !pane.hasTextFocus() ||
            !singleCaret() ||
            !pane.getPosition()?.equals(position)
          )
            return;
          const range = Range.fromPositions(
            model.getPositionAt(result.start),
            model.getPositionAt(result.end),
          );
          const heading = result.kind === "heading";
          published = true;
          return {
            suggestions: result.items.map(({ label, insertText }, index) => ({
              range,
              insertText,
              label: heading ? "#" + insertText : label,
              detail: heading
                ? label
                : tr("作業ツリーのファイル", "Worktree file"),
              kind: heading
                ? languages.CompletionItemKind.Reference
                : languages.CompletionItemKind.File,
              sortText: String(index).padStart(6, "0"),
              filterText: result.prefix + label,
            })),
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
  const control = navigator.userAgent.includes("Macintosh")
    ? KeyMod.WinCtrl
    : KeyMod.CtrlCmd;
  const action = pane.addAction({
    id: "grove.markdown.linkSuggestions",
    label: tr("Markdown のリンク先を補完", "Complete Markdown link"),
    keybindings: [control | KeyCode.Space],
    precondition: "editorTextFocus && !editorReadonly && !suggestWidgetVisible",
    contextMenuGroupId: "1_modification",
    run() {
      dismiss();
      manual = !pane.inComposition && singleCaret();
      // Monaco invokes the active provider group synchronously for an explicit request.
      try {
        return pane.getAction("editor.action.triggerSuggest")?.run();
      } finally {
        manual = false;
      }
    },
  });
  const subscriptions = [
    provider,
    action,
    pane.onKeyDown((event) => {
      if (event.keyCode === KeyCode.Escape) dismiss();
    }),
    pane.onDidCompositionStart(dismiss),
    pane.onDidBlurEditorWidget(dismiss),
    pane.onDidChangeModel(dismiss),
    pane.onDidChangeModelContent(dismiss),
    pane.onDidChangeCursorSelection(dismiss),
  ];
  return () => {
    dismiss();
    for (const subscription of subscriptions) subscription.dispose();
  };
}
