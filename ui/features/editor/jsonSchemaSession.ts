import {
  editor,
  languages,
  MarkerSeverity,
  Range,
} from "monaco-editor/editor/editor.api.js";
import SchemaWorker from "./jsonSchema.worker.ts?worker";
import type { SchemaInput, SchemaResult } from "./jsonSchemaAnalysis.ts";

export type SchemaStatus =
  | NonNullable<SchemaResult["issue"]>
  | "pending"
  | "timeout"
  | "unavailable"
  | number;
export type SchemaSource = { path: string; text: string };
const owner = "grove-json-schema";
// JSONPath と同じ規模の本文と待ち時間に制限し、正規表現の評価が戻らない場合にも処理を打ち切る。
const maxDocumentChars = 512 * 1024;
const timeoutMs = 2000;

export function attachJsonSchema(
  model: editor.ITextModel,
  path: string,
  schema: SchemaSource,
  update: (status: SchemaStatus) => void,
) {
  let disposed = false;
  // Monaco の JSON Worker はこのモデルで選んだローカルスキーマを参照できない。
  // vscode-json-languageservice の SchemaResolveError は Monaco では文字列のコードになる。
  const schemaResolveError = "768";
  let validatedVersion: number | undefined;
  let hidden: editor.IMarker[] = [];
  const builtIn = () =>
    editor.getModelMarkers({ owner: "json", resource: model.uri });
  function excludeFetchError() {
    if (model.isDisposed() || validatedVersion !== model.getVersionId()) return;
    const markers = builtIn();
    const errors = markers.filter(
      (marker) => marker.code === schemaResolveError,
    );
    if (!errors.length) return;
    hidden = errors;
    editor.setModelMarkers(
      model,
      "json",
      markers.filter((marker) => marker.code !== schemaResolveError),
    );
  }
  const listener = editor.onDidChangeMarkers((uris) => {
    if (uris.some((uri) => uri.toString() === model.uri.toString()))
      excludeFetchError();
  });
  function restoreFetchError() {
    const restore =
      hidden.length &&
      !model.isDisposed() &&
      validatedVersion === model.getVersionId();
    validatedVersion = undefined;
    if (restore) {
      const current = builtIn();
      if (!current.some((marker) => marker.code === schemaResolveError))
        editor.setModelMarkers(model, "json", [...current, ...hidden]);
    }
    hidden = [];
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  function clear() {
    clearTimeout(timer);
    cancel?.();
    restoreFetchError();
    if (!model.isDisposed()) editor.setModelMarkers(model, owner, []);
  }
  function request(offset?: number) {
    clearTimeout(timer);
    cancel?.();
    if (model.getValueLength() > maxDocumentChars) {
      update("limit");
      return;
    }
    const version = model.getVersionId();
    return new Promise<SchemaResult | undefined>((resolve) => {
      let worker: Worker | undefined;
      let deadline: ReturnType<typeof setTimeout> | undefined;
      function finish(
        result?: SchemaResult,
        error?: "timeout" | "unavailable",
      ) {
        if (cancel !== abort) return;
        cancel = undefined;
        clearTimeout(deadline);
        worker?.terminate();
        if (
          disposed ||
          model.isDisposed() ||
          model.getVersionId() !== version
        ) {
          resolve(undefined);
          return;
        }
        if (error || result?.issue) restoreFetchError();
        if (result && !result.issue) {
          validatedVersion = version;
          excludeFetchError();
        }
        if (error) update(error);
        if (result) {
          editor.setModelMarkers(
            model,
            owner,
            result.diagnostics.map(({ start, end, message }) => ({
              ...Range.fromPositions(
                model.getPositionAt(start),
                model.getPositionAt(end),
              ),
              severity: MarkerSeverity.Warning,
              source: "JSON Schema",
              message,
            })),
          );
          update(result.issue ?? result.diagnostics.length);
        }
        resolve(result);
      }
      function abort() {
        finish();
      }
      cancel = abort;
      try {
        worker = new SchemaWorker();
        worker.onmessage = ({ data }: MessageEvent<SchemaResult>) =>
          finish(data);
        worker.onerror = worker.onmessageerror = () =>
          finish(undefined, "unavailable");
        deadline = setTimeout(() => finish(undefined, "timeout"), timeoutMs);
        worker.postMessage({
          path,
          schemaPath: schema.path,
          schema: schema.text,
          text: model.getValue(),
          offset,
        } satisfies SchemaInput);
      } catch {
        finish(undefined, "unavailable");
      }
    });
  }
  const subscription = model.onDidChangeContent(() => {
    clear();
    update("pending");
    timer = setTimeout(() => void request(), 200);
  });
  const provider = languages.registerCompletionItemProvider(
    { language: "json", scheme: model.uri.scheme },
    {
      async provideCompletionItems(current, position, context, token) {
        if (
          current !== model ||
          token.isCancellationRequested ||
          context.triggerKind !== languages.CompletionTriggerKind.Invoke
        )
          return;
        const version = model.getVersionId();
        const result = await request(model.getOffsetAt(position));
        if (
          !result ||
          disposed ||
          model.isDisposed() ||
          version !== model.getVersionId() ||
          token.isCancellationRequested
        )
          return;
        return {
          suggestions: result.completions.map(
            ({ start, end, label, filterText, insertText, snippet }) => ({
              label,
              filterText,
              insertText,
              kind: languages.CompletionItemKind.Value,
              detail: "JSON Schema",
              range: Range.fromPositions(
                model.getPositionAt(start),
                model.getPositionAt(end),
              ),
              insertTextRules: snippet
                ? languages.CompletionItemInsertTextRule.InsertAsSnippet
                : undefined,
            }),
          ),
        };
      },
    },
  );
  function detach() {
    if (disposed) return;
    disposed = true;
    listener.dispose();
    subscription.dispose();
    provider.dispose();
    disposal.dispose();
    clear();
  }
  const disposal = model.onWillDispose(detach);
  update("pending");
  void request();
  return detach;
}

export function selectSchemaWarning(pane: editor.IStandaloneCodeEditor) {
  const model = pane.getModel();
  const selection = pane.getSelection();
  if (!model || !selection || pane.inComposition) return;
  const warnings = editor
    .getModelMarkers({ owner, resource: model.uri })
    .sort(Range.compareRangesUsingStarts);
  const current = warnings.findLastIndex((marker) =>
    selection.equalsRange(marker),
  );
  const target = warnings[current + 1] ?? warnings[0];
  if (!target) return;
  pane.setSelection(target);
  pane.revealRangeInCenterIfOutsideViewport(target);
  pane.focus();
}
