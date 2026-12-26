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
import { openApiDraft } from "./openApiDraft.ts";

const field =
  "w-full min-w-0 rounded border border-solid border-grove-line bg-grove-dark px-2 py-1 text-[#e2ebe6]";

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
  const [operationIndex, selectOperation] = useState("");
  const [base, setBase] = useState("");
  const [values, setValues] = useState<(string | undefined)[]>([]);
  const [copied, setCopied] = useState<{ draft: string; manual: boolean }>();
  const output = useRef<HTMLTextAreaElement>(null);
  const operation =
    operationIndex === "" ? undefined : operations[Number(operationIndex)];
  const parameters = operation?.parameters ?? [];
  const draft = operation && openApiDraft(operation, base.trim(), values);

  function changeValue(index: number, value: string | undefined) {
    setValues((current) =>
      parameters.map((_, position) =>
        position === index ? value : current[position],
      ),
    );
    setCopied(undefined);
  }

  async function copyDraft() {
    if (!draft) return;
    try {
      await navigator.clipboard.writeText(draft);
      setCopied({ draft, manual: false });
    } catch {
      const textarea = output.current;
      if (textarea?.value !== draft) return;
      textarea.focus();
      textarea.select();
      setCopied({ draft, manual: true });
    }
  }

  return (
    <div className="grid min-w-0 gap-2">
      <label className="grid min-w-0 gap-1">
        {tr("操作", "Operation")}
        <select
          className={field}
          value={operationIndex}
          onChange={(event) => {
            selectOperation(event.currentTarget.value);
            setValues([]);
            setCopied(undefined);
          }}
        >
          <option value="" disabled>
            {tr("操作を選択", "Select an operation")}
          </option>
          {operations.map((operation, index) => (
            <option key={`${operation.method} ${operation.path}`} value={index}>
              {operation.method} {operation.path}
            </option>
          ))}
        </select>
      </label>
      {operation?.problem && (
        <p className="m-0 text-[#ffaaa2]">
          {unsupportedDraft(operation.problem)}
        </p>
      )}
      {operation && !operation.problem && (
        <label className="grid min-w-0 gap-1">
          {tr("ローカルサーバー URL", "Local server URL")}
          <input
            className={`${field} font-mono`}
            placeholder="http://127.0.0.1:3000"
            value={base}
            spellCheck={false}
            onChange={(event) => {
              setBase(event.currentTarget.value);
              setCopied(undefined);
            }}
          />
        </label>
      )}
      {parameters.length > 0 && (
        <div className="grid min-w-0 gap-2 @[340px]:grid-cols-2">
          {parameters.map(({ name, location, type }, index) => {
            const sendEmpty = values[index] === "";
            const allowEmpty = location === "query" && type === "string";
            return (
              <div
                key={`${location}:${name}`}
                className="grid min-w-0 content-start gap-1"
              >
                <label className="grid min-w-0 gap-1">
                  <span>
                    {location === "path"
                      ? tr("パス", "Path")
                      : tr("クエリ", "Query")}{" "}
                    <code>{name}</code>
                  </span>
                  <input
                    className={`${field} font-mono`}
                    value={values[index] ?? ""}
                    spellCheck={false}
                    aria-required={!sendEmpty}
                    disabled={sendEmpty}
                    onChange={(event) =>
                      changeValue(index, event.currentTarget.value || undefined)
                    }
                  />
                </label>
                {allowEmpty && (
                  <label className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={sendEmpty}
                      name={name}
                      onChange={(event) =>
                        changeValue(
                          index,
                          event.currentTarget.checked ? "" : undefined,
                        )
                      }
                    />
                    {tr(
                      `${name} に空文字を使う`,
                      `Use an empty value for ${name}`,
                    )}
                  </label>
                )}
              </div>
            );
          })}
        </div>
      )}
      {operation &&
        !operation.problem &&
        parameters.every((_, index) => values[index] !== undefined) &&
        base.trim() &&
        !draft && (
          <p className="m-0 text-[#ffaaa2]">
            {tr(
              "http://localhost、http://127.0.0.1、http://[::1] のいずれかの URL と、パスやパラメーターの形式を確認してください。",
              "Use http://localhost, http://127.0.0.1, or http://[::1], and check the path and parameter formats.",
            )}
          </p>
        )}
      {draft && (
        <>
          <label className="grid min-w-0 gap-1">
            {tr(".http 下書き", ".http draft")}
            <textarea
              className={`${field} resize-none font-mono`}
              ref={output}
              readOnly
              rows={2}
              spellCheck={false}
              value={draft}
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="primary"
              onClick={() => void copyDraft()}
            >
              {tr("下書きをコピー", "Copy draft")}
            </button>
            {copied?.draft === draft && (
              <output>
                {copied.manual
                  ? tr(
                      "下書きを選択しました。Ctrl/Cmd+C でコピーしてください。",
                      "Draft selected. Press Ctrl/Cmd+C to copy.",
                    )
                  : tr(
                      ".http ファイルに貼り付けてください。",
                      "Paste into a .http file.",
                    )}
              </output>
            )}
          </div>
        </>
      )}
    </div>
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
    opener.current?.focus();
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
