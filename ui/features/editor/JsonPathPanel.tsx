import type { editor } from "monaco-editor/editor/editor.api.js";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import { editorAction, editorPanel } from "./editorStyles.ts";
import {
  MAX_JSON_PATH_DOCUMENT_CHARS,
  MAX_JSON_PATH_EXPRESSION_CHARS,
  type JsonPathError,
  type JsonPathMatch,
  type JsonPathQuery,
  type JsonPathResult,
} from "./jsonPathQuery.ts";
import JsonPathWorker from "./jsonPath.worker.ts?worker";

const JSON_PATH_TIMEOUT_MS = 2_000;

type ViewError = JsonPathError | "changed" | "timeout" | "unavailable";
type SourcePosition = { line: number; column: number };
type SourceVersion = { model: editor.ITextModel; version: number };
type View =
  | { pending: true }
  | { error: ViewError }
  | {
      source: SourceVersion;
      matches: (JsonPathMatch & SourcePosition)[];
      limited: boolean;
    };

export function JsonPathPanel({
  editorRef,
  jump,
  close,
}: {
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>;
  jump: (position: SourcePosition) => void;
  close: () => void;
}) {
  const [expression, setExpression] = useState("");
  const [view, setView] = useState<View>();
  const cancelRun = useRef<(() => void) | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    input.current?.focus();
    const editor = editorRef.current;
    function invalidateResults() {
      cancelRun.current?.();
      setView((current) => (current ? { error: "changed" } : undefined));
    }
    const content = editor?.onDidChangeModelContent(invalidateResults);
    const model = editor?.onDidChangeModel(invalidateResults);
    return () => {
      content?.dispose();
      model?.dispose();
      cancelRun.current?.();
    };
  }, [editorRef]);

  function isCurrent(source: SourceVersion) {
    const current = editorRef.current?.getModel();
    return (
      current === source.model && current.getVersionId() === source.version
    );
  }

  function run() {
    cancelRun.current?.();
    const model = editorRef.current?.getModel();
    if (!model) {
      setView({ error: "unavailable" });
      return;
    }
    if (model.getValueLength() > MAX_JSON_PATH_DOCUMENT_CHARS) {
      setView({ error: "document-limit" });
      return;
    }
    if (expression.length > MAX_JSON_PATH_EXPRESSION_CHARS) {
      setView({ error: "expression-limit" });
      return;
    }

    const source = { model, version: model.getVersionId() };
    let worker: Worker;
    try {
      worker = new JsonPathWorker();
    } catch {
      setView({ error: "unavailable" });
      return;
    }
    const deadline = performance.now() + JSON_PATH_TIMEOUT_MS;
    const timer = setTimeout(
      () => finish({ error: "timeout" }),
      JSON_PATH_TIMEOUT_MS,
    );

    function cancel() {
      cancelRun.current = undefined;
      clearTimeout(timer);
      worker.terminate();
    }
    function finish(result: JsonPathResult | { error: ViewError }) {
      if (cancelRun.current !== cancel) return;
      cancel();
      if (!isCurrent(source)) {
        setView({ error: "changed" });
      } else if (performance.now() >= deadline) {
        setView({ error: "timeout" });
      } else if ("error" in result) {
        setView(result);
      } else {
        setView({
          source,
          limited: result.limited,
          matches: result.matches.map((match) => {
            const position = source.model.getPositionAt(match.offset);
            return {
              ...match,
              line: position.lineNumber,
              column: position.column,
            };
          }),
        });
      }
    }
    cancelRun.current = cancel;
    worker.onmessage = ({ data }: MessageEvent<JsonPathResult>) => finish(data);
    worker.onerror = (event) => {
      event.preventDefault();
      finish({ error: "unavailable" });
    };
    worker.onmessageerror = () => finish({ error: "unavailable" });
    setView({ pending: true });
    try {
      worker.postMessage({
        text: model.getValue(),
        expression,
      } satisfies JsonPathQuery);
    } catch {
      finish({ error: "unavailable" });
    }
  }

  const pending = !!view && "pending" in view;
  return (
    <section aria-label="JSONPath" className={editorPanel}>
      <div
        role="presentation"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !isCompositionKey(event.nativeEvent)) {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
        }}
      >
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!pending && expression.trim()) run();
          }}
        >
          <label className="grid min-w-32 flex-1 gap-1">
            {tr("JSONPath の式", "JSONPath expression")}
            <input
              ref={input}
              className="min-w-0 rounded border border-grove-line bg-[#121514] px-2 py-1 font-mono text-[#d7dfdb]"
              spellCheck={false}
              placeholder="$.orders[*].id"
              value={expression}
              onChange={(event) => {
                setExpression(event.currentTarget.value);
                cancelRun.current?.();
                setView(undefined);
              }}
            />
          </label>
          <button
            className={editorAction}
            type="submit"
            disabled={!expression.trim() || pending}
          >
            {tr("実行", "Evaluate")}
          </button>
          <button className={editorAction} type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </form>
        {pending && (
          <output className="mt-2 block">
            {tr("JSONPath を評価しています…", "Evaluating JSONPath…")}
          </output>
        )}
        {view && "error" in view && (
          <p role="alert" className="mt-2 mb-0 text-[#ffaaa2]">
            {errorMessage(view.error)}
          </p>
        )}
        {view && "matches" in view && (
          <>
            <output className="mt-2 block">
              {view.limited
                ? tr(
                    `先頭 ${view.matches.length} 件を表示しています。式で絞り込めます。`,
                    `Showing the first ${view.matches.length} results. Refine the expression to narrow them down.`,
                  )
                : tr(
                    `${view.matches.length} 件`,
                    view.matches.length === 1
                      ? "1 result"
                      : `${view.matches.length} results`,
                  )}
            </output>
            {view.matches.length > 0 && (
              <ul
                aria-label={tr("JSONPath の結果", "JSONPath results")}
                className="m-0 list-none p-0"
              >
                {view.matches.map((match, index) => (
                  <li key={index} className="border-t border-grove-line">
                    <button
                      type="button"
                      className="grid w-full gap-0.5 rounded px-1 py-1.5 text-left hover:bg-[#29342e] focus-visible:outline focus-visible:outline-[#58c794]"
                      onClick={() => {
                        if (isCurrent(view.source)) jump(match);
                        else setView({ error: "changed" });
                      }}
                    >
                      <span className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
                        <code className="wrap-anywhere text-[#b8dbc7]">
                          {match.path}
                        </code>
                        <span>
                          {tr(
                            `${match.line} 行・${match.column} 列`,
                            `Line ${match.line}, column ${match.column}`,
                          )}
                        </span>
                      </span>
                      <code className="wrap-anywhere whitespace-pre-wrap text-[#d7dfdb]">
                        {match.value}
                      </code>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function errorMessage(error: ViewError) {
  switch (error) {
    case "changed":
      return tr(
        "JSON が更新されました。もう一度実行してください。",
        "The JSON changed. Evaluate the expression again.",
      );
    case "unavailable":
      return tr(
        "評価を開始または完了できませんでした。もう一度実行してください。",
        "Evaluation could not start or finish. Try again.",
      );
    case "timeout":
      return tr(
        "評価が時間切れになりました。式を絞り込んで再実行してください。",
        "Evaluation timed out. Refine the expression and try again.",
      );
    case "document-limit":
      return tr(
        "JSON が大きすぎます。小さいファイルで実行してください。",
        "The JSON is too large. Evaluate the expression in a smaller file.",
      );
    case "document-depth":
      return tr(
        "JSON の入れ子が深すぎます。対象の JSON を絞って再実行してください。",
        "The JSON nests too deeply. Narrow the JSON document and try again.",
      );
    case "expression-depth":
      return tr(
        "JSONPath の式の入れ子が深すぎます。式を簡単にして再実行してください。",
        "The JSONPath expression nests too deeply. Simplify it and try again.",
      );
    case "expression-limit":
      return tr(
        "JSONPath の式が長すぎます。式を短くして再実行してください。",
        "The JSONPath expression is too long. Shorten it and try again.",
      );
    case "json":
      return tr(
        "JSON の構文を修正して再実行してください。",
        "Correct the JSON syntax and try again.",
      );
    case "duplicate-key":
      return tr(
        "同じオブジェクト内に重複するキーがあります。キーを修正して再実行してください。",
        "An object contains duplicate keys. Correct the keys and try again.",
      );
    case "unicode":
      return tr(
        "JSON に対になっていない Unicode サロゲートがあります。文字を修正して再実行してください。",
        "The JSON contains an unpaired Unicode surrogate. Correct the character and try again.",
      );
    case "document-number":
      return tr(
        "JSON に安全な範囲を外れるか、精度を失う数値があります。対象の値を確認してください。",
        "A JSON number is outside the safe range or loses precision. Check the document.",
      );
    case "expression-number":
      return tr(
        "式に安全な範囲を外れるか、精度を失う数値があります。数値を確認して再実行してください。",
        "A number in the expression is outside the safe range or loses precision. Check it and try again.",
      );
    case "query":
      return tr(
        "JSONPath の式を解釈できません。RFC 9535 の構文を確認してください。",
        "Could not parse the JSONPath expression. Check its RFC 9535 syntax.",
      );
    case "work-limit":
      return tr(
        "JSON の読み取りが上限に達しました。式で対象を絞って再実行してください。",
        "Evaluation exceeded the document read limit. Refine the expression and try again.",
      );
    case "evaluation":
      return tr(
        "JSONPath を評価できませんでした。式を絞り込んで再実行してください。",
        "JSONPath evaluation failed. Refine the expression and try again.",
      );
  }
}
