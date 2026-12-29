import { restoreFileActionFocus } from "./FileActionBar.tsx";
import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { FileCode2 } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { editorAction, editorPanel } from "./editorStyles.ts";
import {
  MAX_EXPANDED_PARAMETERS,
  MAX_OPENAPI_ENTRIES,
  readOpenApi,
  type DraftProblem,
  type OpenApiDocument,
  type OpenApiOperation,
} from "./openApiDocument.ts";
import { RequestDraftForm } from "./RequestDraftForm.tsx";

function unsupportedDraft(problem: DraftProblem) {
  switch (problem) {
    case "method":
      return tr(
        "この HTTP メソッドは .http から送信できません。",
        "This HTTP method cannot be sent from .http files.",
      );
    case "security":
      return tr(
        "この操作には認証が必要です。.http でリクエストを手動で作成してください。",
        "This operation requires authentication. Create the request manually in a .http file.",
      );
    case "requestBody":
      return tr(
        "この操作には本文が必要です。.http でリクエストを手動で作成してください。",
        "This operation requires a body. Create the request manually in a .http file.",
      );
    case "parameters":
      return tr(
        "必要なパラメーターを下書きに変換できません。.http でリクエストを手動で作成してください。",
        "Required parameters cannot be converted. Create the request manually in a .http file.",
      );
    case "reference":
      return tr(
        "操作に必要な定義をこのファイル内で解決できません。",
        "A definition required by this operation cannot be resolved in this file.",
      );
  }
}

function DraftDetails({ operations }: { operations: OpenApiOperation[] }) {
  return (
    <RequestDraftForm
      label={tr("操作", "Operation")}
      placeholder={tr("操作を選択", "Select an operation")}
      choices={operations.map((operation) => ({
        label: `${operation.method} ${operation.path}`,
        ...(operation.problem
          ? { problem: unsupportedDraft(operation.problem) }
          : { target: operation }),
      }))}
    />
  );
}

export function useOpenApiOperations(
  path: string,
  enabled: boolean,
  editing: RefObject<editor.IStandaloneCodeEditor | null>,
) {
  const [document, setDocument] = useState<OpenApiDocument>();
  const opener = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const offered = enabled && /\.(json|ya?ml)$/i.test(path);
  const visible = offered && document !== undefined;

  const close = useCallback(() => {
    setDocument(undefined);
    restoreFileActionFocus(opener.current);
  }, []);

  useLayoutEffect(() => {
    const section = panel.current;
    if (!visible || !section) return;
    const listener = editing.current
      ?.getModel()
      ?.onDidChangeContent(() => setDocument(undefined));
    function onEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      close();
    }
    section.addEventListener("keydown", onEscape);
    (section.querySelector("select") ?? section).focus();
    return () => {
      section.removeEventListener("keydown", onEscape);
      listener?.dispose();
    };
  }, [close, editing, visible]);

  function toggle() {
    if (visible) return close();
    const pane = editing.current;
    if (!pane || pane.getRawOptions().readOnly) return;
    const model = pane.getModel();
    if (model) setDocument(readOpenApi(path, model.getValue(undefined, true)));
  }

  if (!offered) return {};
  const title = tr("OpenAPI の操作", "OpenAPI operations");
  return {
    toolbar: (
      <button
        type="button"
        className={editorAction}
        ref={opener}
        aria-expanded={visible}
        onClick={toggle}
      >
        <FileCode2 size={14} aria-hidden="true" />
        {title}
      </button>
    ),
    panel: document && (
      <section
        aria-label={title}
        tabIndex={-1}
        ref={panel}
        className={`${editorPanel} @container max-h-[62%]! focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-[#84ba96]`}
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="m-0 text-[13px] font-semibold text-[#dceae2]">
            {title}
          </h2>
          <button type="button" className={editorAction} onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </div>
        {document.kind === "invalid" ? (
          <p className="m-0" role="alert">
            {tr(
              "本文を OpenAPI 3.1 の JSON または YAML として読み込めません。",
              "Could not read the buffer as OpenAPI 3.1 JSON or YAML.",
            )}
          </p>
        ) : document.kind === "tooLarge" ? (
          <p className="m-0" role="alert">
            {tr(
              "OpenAPI の本文は 512 KiB までです。",
              "The OpenAPI buffer is limited to 512 KiB.",
            )}
          </p>
        ) : document.kind === "tooComplex" ? (
          <p className="m-0" role="alert">
            {document.limit === "operations"
              ? tr(
                  `操作と未解決のパスが ${MAX_OPENAPI_ENTRIES.toLocaleString()} 件を超えています。必要なパスだけを含む仕様を開いてください。`,
                  `The document lists more than ${MAX_OPENAPI_ENTRIES.toLocaleString()} operations and unresolved paths. Open a document containing only the paths you need.`,
                )
              : tr(
                  `参照を展開したパラメーターが ${MAX_EXPANDED_PARAMETERS.toLocaleString()} 件を超えています。必要なパスだけを含む仕様を開いてください。`,
                  `The document expands to more than ${MAX_EXPANDED_PARAMETERS.toLocaleString()} parameters. Open a document containing only the paths you need.`,
                )}
          </p>
        ) : document.operations.length ? (
          <DraftDetails operations={document.operations} />
        ) : (
          <p className="m-0">
            {tr("操作が見つかりません。", "No operations found.")}
          </p>
        )}
        {document.kind === "operations" &&
          document.unresolvedPaths.length > 0 && (
            <details className="mt-2">
              <summary>
                {tr("解決できないパス定義", "Unresolved path definitions")}
              </summary>
              <ul className="my-1 pl-5 font-mono">
                {document.unresolvedPaths.map((path) => (
                  <li key={path}>{path}</li>
                ))}
              </ul>
            </details>
          )}
      </section>
    ),
  };
}
