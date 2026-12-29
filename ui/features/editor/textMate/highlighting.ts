import { editor } from "monaco-editor/editor/editor.api.js";
import { tr } from "../../../shared/ja.ts";
import {
  MAX_TEXT_MATE_SOURCE_UTF16,
  supportsTextMate,
  type TextMateFailure,
} from "./protocol.ts";
import { readTextMateSettings, subscribeTextMate } from "./settingsStorage.ts";
import { requestTextMate } from "./workerClient.ts";
import "./textMate.css";

const EDIT_IDLE_BEFORE_HIGHLIGHT_MS = 150;

export function attachTextMateHighlighting(
  pane: editor.IStandaloneCodeEditor,
  path: string,
) {
  const model = pane.getModel();
  if (!model || !supportsTextMate(path, model.getLanguageId())) return;
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const decorations = pane.createDecorationsCollection();
  const report = textMateStatus(pane);
  let scheduled: ReturnType<typeof setTimeout> | undefined;
  let active: AbortController | undefined;
  let settings = readTextMateSettings();

  function cancelPending() {
    clearTimeout(scheduled);
    active?.abort();
  }
  function clear(reason?: TextMateFailure) {
    decorations.clear();
    report(reason);
  }
  const refresh = () => {
    cancelPending();
    if (!settings?.enabled) return;
    let binding: (typeof settings.bindings)[number] | undefined;
    for (const candidate of settings.bindings)
      if (
        name.endsWith(candidate.suffix) &&
        (!binding || candidate.suffix.length > binding.suffix.length)
      )
        binding = candidate;
    if (!binding) return;
    if (model.getValueLength() > MAX_TEXT_MATE_SOURCE_UTF16) {
      clear("limit");
      return;
    }
    const scope = binding.scope;
    const bundle = settings.bundle;
    const requestedVersion = model.getVersionId();
    scheduled = setTimeout(() => {
      const request = new AbortController();
      active = request;
      const current = () =>
        !request.signal.aborted &&
        pane.getModel() === model &&
        model.getVersionId() === requestedVersion;
      void requestTextMate(
        { kind: "color", bundle, scope, source: model.getValue() },
        request.signal,
      )
        .then((result) => {
          if (!current()) return;
          if (result.kind !== "spans") {
            clear(
              result.kind === "unavailable"
                ? (result.reason ?? "grammar")
                : "grammar",
            );
            return;
          }
          report();
          decorations.set(
            result.spans.map(({ line, start, end, color }) => ({
              range: {
                startLineNumber: line,
                startColumn: start + 1,
                endLineNumber: line,
                endColumn: end + 1,
              },
              options: { inlineClassName: `gc-textmate-${color}` },
            })),
          );
        })
        .catch(() => {
          if (current()) clear("grammar");
        });
    }, EDIT_IDLE_BEFORE_HIGHLIGHT_MS);
  };
  const unsubscribe = subscribeTextMate(() => {
    settings = readTextMateSettings();
    clear();
    refresh();
  });
  const changes = model.onDidChangeContent(refresh);
  refresh();
  return () => {
    unsubscribe();
    changes.dispose();
    cancelPending();
    clear();
  };
}

const messages = {
  grammar: tr(
    "TextMate の文法を適用できませんでした。設定からバンドルを選び直してください。",
    "Couldn't apply the TextMate grammar. Choose the bundle again in Settings.",
  ),
  limit: tr(
    "TextMate の表示上限を超えています。本文を短くすると再試行できます。",
    "This file exceeds the TextMate highlighting limits. Shorten the text to retry.",
  ),
  timeout: tr(
    "TextMate の色付けが時間内に終わりませんでした。ファイルを開き直すと再試行できます。",
    "TextMate highlighting timed out. Reopen the file to retry.",
  ),
};

function textMateStatus(pane: editor.IStandaloneCodeEditor) {
  let node: HTMLOutputElement | undefined;
  const widget: editor.IOverlayWidget = {
    getId: () => "grove.textmate.status",
    getDomNode: () => node!,
    getPosition: () => ({
      preference: editor.OverlayWidgetPositionPreference.BOTTOM_RIGHT_CORNER,
    }),
  };
  return (reason?: TextMateFailure) => {
    if (!reason) {
      if (node) {
        pane.removeOverlayWidget(widget);
        node = undefined;
      }
      return;
    }
    if (!node) {
      node = document.createElement("output");
      node.className = "gc-textmate-status";
      node.textContent = messages[reason];
      pane.addOverlayWidget(widget);
    } else node.textContent = messages[reason];
  };
}
