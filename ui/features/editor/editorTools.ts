import { editor, MarkerSeverity } from "monaco-editor/editor/editor.api.js";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import type { Issue } from "./validate.ts";
import type { ValidationRequest, ValidationResult } from "./validate.worker.ts";
import ValidationWorker from "./validate.worker.ts?worker";

// Bound diagnostics in Monaco and in the problems panel, including Java reports.
const MARKER_LIMIT = 100;
const VALIDATION_TIMEOUT_MS = 5_000;
const VALIDATION_DEBOUNCE_MS = 250;

export function showIssues(
  model: editor.ITextModel,
  issues: (Issue & { severity?: "error" | "warning" })[],
  owner = "grove",
) {
  if (model.isDisposed()) return;
  editor.setModelMarkers(
    model,
    owner,
    issues.slice(0, MARKER_LIMIT).map((issue) => ({
      severity:
        issue.severity === "warning"
          ? MarkerSeverity.Warning
          : MarkerSeverity.Error,
      message: issue.message,
      startLineNumber: issue.line,
      endLineNumber: issue.line,
      startColumn: issue.column,
      endColumn: issue.column + 1,
    })),
  );
}
export function monitor(
  model: editor.ITextModel,
  path: string,
  sessionId: string,
  report: (markers: editor.IMarker[]) => void,
) {
  const initialVersion = model.getVersionId();
  const update = () =>
    report(editor.getModelMarkers({ resource: model.uri, take: MARKER_LIMIT }));
  const listener = editor.onDidChangeMarkers((uris) => {
    if (uris.some((uri) => uri.toString() === model.uri.toString())) update();
  });
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let validationWorker: Worker | undefined;
  const supported = /\.(ya?ml|toml|xml|xsd|xsl|pom|svg)$/i.test(path);
  function validate() {
    if (!supported) return;
    clearTimeout(debounceTimer);
    if (deadline !== undefined) {
      clearTimeout(deadline);
      validationWorker?.terminate();
      validationWorker = undefined;
      deadline = undefined;
    }
    debounceTimer = setTimeout(() => {
      validationWorker ??= new ValidationWorker();
      const activeValidationWorker = validationWorker;
      const failed = () => {
        if (validationWorker !== activeValidationWorker) return;
        clearTimeout(deadline);
        deadline = undefined;
        activeValidationWorker.terminate();
        validationWorker = undefined;
        showIssues(model, [
          {
            line: 1,
            column: 1,
            message: tr(
              "検査に失敗したか、時間切れになりました。",
              "Validation failed or timed out.",
            ),
          },
        ]);
      };
      activeValidationWorker.onerror = failed;
      activeValidationWorker.onmessage = ({
        data: validation,
      }: MessageEvent<ValidationResult>) => {
        if (
          activeValidationWorker !== validationWorker ||
          model.isDisposed() ||
          validation.version !== model.getVersionId()
        )
          return;
        clearTimeout(deadline);
        deadline = undefined;
        showIssues(model, validation.issues);
      };
      deadline = setTimeout(failed, VALIDATION_TIMEOUT_MS);
      activeValidationWorker.postMessage({
        text: model.getValue(),
        path,
        version: model.getVersionId(),
      } satisfies ValidationRequest);
    }, VALIDATION_DEBOUNCE_MS);
  }
  const change = model.onDidChangeContent(() => {
    if (/\.java$/i.test(path)) showIssues(model, []);
    validate();
  });
  validate();
  void call("indentation", sessionId, path)
    .then((options) => {
      if (!model.isDisposed() && model.getVersionId() === initialVersion)
        model.updateOptions(options);
    })
    .catch((e) => {
      if (!model.isDisposed())
        showIssues(model, [{ line: 1, column: 1, message: String(e) }]);
    });
  return () => {
    clearTimeout(deadline);
    clearTimeout(debounceTimer);
    change.dispose();
    listener.dispose();
    validationWorker?.terminate();
  };
}
