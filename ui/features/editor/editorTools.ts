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
const MAX_JSON5_VALIDATION_SOURCE_UTF16 = 512 * 1024;

function json5Message(message: string) {
  if (message === "JSON5: invalid end of input")
    return tr("JSON5 の末尾で入力が途切れています。", message);
  if (message === "JSON5: invalid identifier character")
    return tr("JSON5 の識別子に使えない文字です。", message);
  const invalid = /^JSON5: invalid character '(.+)'$/u.exec(message);
  return invalid
    ? tr(`JSON5 のこの位置では「${invalid[1]}」を使えません。`, message)
    : message;
}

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
      message:
        owner === "grove-json5" ? json5Message(issue.message) : issue.message,
      startLineNumber: issue.line,
      endLineNumber: issue.line,
      startColumn: issue.column,
      endColumn: issue.endColumn ?? issue.column + 1,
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
  const isJson5 = /\.json5$/i.test(path);
  const validationOwner = isJson5 ? "grove-json5" : "grove";
  const supported =
    isJson5 || /\.(ya?ml|toml|xml|xsd|xsl|pom|svg)$/i.test(path);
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
      if (
        isJson5 &&
        model.getValueLength() > MAX_JSON5_VALIDATION_SOURCE_UTF16
      ) {
        showIssues(
          model,
          [
            {
              line: 1,
              column: 1,
              severity: "warning",
              message: tr(
                "JSON5 の本文が構文検査の上限を超えています。",
                "This JSON5 file exceeds the syntax validation limit.",
              ),
            },
          ],
          validationOwner,
        );
        return;
      }
      const reportFailure = () => {
        showIssues(
          model,
          [
            {
              line: 1,
              column: 1,
              message: tr(
                "検査に失敗したか、時間切れになりました。",
                "Validation failed or timed out.",
              ),
            },
          ],
          validationOwner,
        );
      };
      try {
        validationWorker ??= new ValidationWorker();
      } catch {
        reportFailure();
        return;
      }
      const activeValidationWorker = validationWorker;
      const failed = () => {
        if (validationWorker !== activeValidationWorker) return;
        clearTimeout(deadline);
        deadline = undefined;
        activeValidationWorker.terminate();
        validationWorker = undefined;
        reportFailure();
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
        showIssues(model, validation.issues, validationOwner);
      };
      deadline = setTimeout(failed, VALIDATION_TIMEOUT_MS);
      try {
        activeValidationWorker.postMessage({
          text: model.getValue(),
          path,
          version: model.getVersionId(),
        } satisfies ValidationRequest);
      } catch {
        failed();
      }
    }, VALIDATION_DEBOUNCE_MS);
  }
  const change = model.onDidChangeContent(() => {
    if (isJson5) showIssues(model, [], validationOwner);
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
    validationWorker = undefined;
    if (isJson5) showIssues(model, [], validationOwner);
  };
}
