import type { editor } from "monaco-editor/editor/editor.api.js";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import { editorAction, editorPanel } from "./editorStyles.ts";
import {
  MAX_XPATH_DOCUMENT_CHARS,
  MAX_XPATH_EXPRESSION_CHARS,
  MAX_XPATH_NAMESPACES_CHARS,
  type XPathError,
  type XPathQuery,
  type XPathResult,
} from "./xpathQuery.ts";
import XPathWorker from "./xpath.worker.ts?worker";

const XPATH_TIMEOUT_MS = 2_000;
const fieldClass =
  "min-w-0 rounded border border-grove-line bg-[#121514] px-2 py-1 font-mono text-[#d7dfdb]";

type ViewError = XPathError | "changed" | "timeout" | "unavailable";
type XPathView = XPathResult | { error: ViewError } | { pending: true };

export function XPathPanel({
  editorRef,
  close,
}: {
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>;
  close: () => void;
}) {
  const [view, setView] = useState<XPathView>();
  const [expression, setExpression] = useState("");
  const [namespaces, setNamespaces] = useState("");
  const cancelRun = useRef<(() => void) | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    input.current?.focus();
    const changed = editorRef.current?.onDidChangeModelContent(() => {
      cancelRun.current?.();
      setView((current) => (current ? { error: "changed" } : undefined));
    });
    return () => {
      changed?.dispose();
      cancelRun.current?.();
    };
  }, [editorRef]);

  function clearResult() {
    cancelRun.current?.();
    setView(undefined);
  }

  function run() {
    clearResult();
    if (expression.length > MAX_XPATH_EXPRESSION_CHARS) {
      setView({ error: "expression-limit" });
      return;
    }
    if (namespaces.length > MAX_XPATH_NAMESPACES_CHARS) {
      setView({ error: "namespace-limit" });
      return;
    }
    const model = editorRef.current?.getModel();
    if (!model) {
      setView({ error: "unavailable" });
      return;
    }
    if (model.getValueLength() > MAX_XPATH_DOCUMENT_CHARS) {
      setView({ error: "document-limit" });
      return;
    }

    const version = model.getVersionId();
    let worker: Worker;
    try {
      worker = new XPathWorker();
    } catch {
      setView({ error: "unavailable" });
      return;
    }
    const deadline = performance.now() + XPATH_TIMEOUT_MS;
    const timer = setTimeout(
      () => finish({ error: "timeout" }),
      XPATH_TIMEOUT_MS,
    );
    function cancel() {
      cancelRun.current = undefined;
      clearTimeout(timer);
      worker.terminate();
    }
    function finish(result: XPathView) {
      if (cancelRun.current !== cancel) return;
      cancel();
      const current = editorRef.current?.getModel();
      if (current !== model || current?.getVersionId() !== version) {
        setView({ error: "changed" });
      } else if (performance.now() >= deadline) {
        setView({ error: "timeout" });
      } else {
        setView(result);
      }
    }
    cancelRun.current = cancel;
    worker.onmessage = ({ data }: MessageEvent<XPathResult>) => finish(data);
    const workerFailed = () => finish({ error: "unavailable" });
    worker.onerror = workerFailed;
    worker.onmessageerror = workerFailed;
    setView({ pending: true });
    try {
      const query: XPathQuery = {
        text: model.getValue(),
        expression,
        namespaces,
      };
      worker.postMessage(query);
    } catch {
      finish({ error: "unavailable" });
    }
  }

  const pending = !!view && "pending" in view;
  return (
    <section aria-label="XPath" className={`${editorPanel} flex flex-col`}>
      <div
        role="presentation"
        className="grid min-h-0 grid-rows-[auto_minmax(0,auto)_minmax(0,auto)] gap-2"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || isCompositionKey(event.nativeEvent))
            return;
          event.preventDefault();
          event.stopPropagation();
          close();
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
            {tr("XPath 3.1 の式", "XPath 3.1 expression")}
            <input
              ref={input}
              className={fieldClass}
              spellCheck={false}
              value={expression}
              onChange={(event) => {
                setExpression(event.currentTarget.value);
                clearResult();
              }}
            />
          </label>
          <button
            className={`${editorAction} aria-disabled:opacity-55`}
            type="submit"
            disabled={!expression.trim()}
            aria-disabled={pending || undefined}
          >
            {tr("実行", "Evaluate")}
          </button>
          <button className={editorAction} type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </form>
        <div className="grid content-start gap-2 overflow-auto">
          <details>
            <summary className="w-fit cursor-pointer">
              {tr("名前空間", "Namespaces")}
            </summary>
            <label className="mt-1 grid gap-1">
              {tr("接頭辞=URI（1行に1件）", "prefix=URI (one per line)")}
              <textarea
                className={fieldClass}
                placeholder="catalog=urn:example:catalog"
                rows={2}
                spellCheck={false}
                value={namespaces}
                onChange={(event) => {
                  setNamespaces(event.currentTarget.value);
                  clearResult();
                }}
              />
            </label>
            <p className="mt-1 mb-0">
              {tr(
                "XML 内で宣言された接頭辞も、式で使う場合はこの欄に指定します。",
                "Add bindings here for every prefix used in the expression, including those declared in the XML.",
              )}
            </p>
          </details>
          <details>
            <summary className="w-fit cursor-pointer">
              {tr("評価の範囲と制限", "Evaluation scope and limits")}
            </summary>
            <p className="mt-1 mb-0">
              {tr(
                "結果はノード、テキスト、数値、真偽値として表示します。数値は倍精度です。",
                "Results display as nodes, text, numbers, or booleans. Numbers use double precision.",
              )}{" "}
              {tr(
                "xml:id は id() で検索できません。",
                "Use an attribute predicate to match xml:id.",
              )}{" "}
              <code>{'//*[@xml:id="foo"]'}</code>
            </p>
          </details>
        </div>
        <div className="overflow-auto border-t border-grove-line pt-1 empty:hidden">
          {pending && (
            <output className="block">
              {tr("XPath を評価しています…", "Evaluating XPath…")}
            </output>
          )}
          {view && "error" in view && (
            <p role="alert" className="m-0 text-[#ffaaa2]">
              {errorMessage(view.error)}
            </p>
          )}
          {view && "matches" in view && (
            <section
              aria-label={tr("XPath の結果", "XPath results")}
              tabIndex={-1}
              className="rounded -outline-offset-2 focus-visible:outline focus-visible:outline-[#58c794]"
            >
              <output className="block">
                {view.limited
                  ? tr(
                      `先頭 ${view.matches.length} 件を表示しています。式を絞り込めます。`,
                      `Showing the first ${view.matches.length} results. Refine the expression to narrow them down.`,
                    )
                  : tr(
                      `${view.matches.length} 件`,
                      view.matches.length === 1
                        ? "1 result"
                        : `${view.matches.length} results`,
                    )}
              </output>
              <ul className="m-0 list-none p-0">
                {view.matches.map((match, index) => (
                  <li
                    key={index}
                    className="border-b border-grove-line py-1.5 last:border-0"
                  >
                    {"path" in match ? (
                      <code className="block text-[#b8dbc7]">{match.path}</code>
                    ) : (
                      <span className="block text-[#b8dbc7]">
                        {match.type === "string"
                          ? tr("テキスト", "Text")
                          : match.type === "number"
                            ? tr("数値", "Number")
                            : tr("真偽値", "Boolean")}
                      </span>
                    )}
                    {match.value === "" ? (
                      <span className="italic">
                        {tr("空の値", "Empty value")}
                      </span>
                    ) : (
                      <code className="block whitespace-pre-wrap text-[#d7dfdb]">
                        {match.value}
                      </code>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </section>
  );
}

function errorMessage(error: ViewError) {
  switch (error) {
    case "changed":
      return tr(
        "XML が更新されました。もう一度実行してください。",
        "The XML changed. Evaluate the expression again.",
      );
    case "timeout":
      return tr(
        "評価に時間がかかりすぎました。式を絞り込んで再実行してください。",
        "Evaluation timed out. Refine the expression and try again.",
      );
    case "unavailable":
      return tr(
        "評価を開始または完了できませんでした。もう一度実行してください。",
        "Evaluation could not start or finish. Try again.",
      );
    case "document-limit":
      return tr(
        "XML が大きすぎます。小さいファイルで実行してください。",
        "The XML is too large. Evaluate the expression in a smaller file.",
      );
    case "expression-limit":
      return tr(
        "XPath 式が長すぎます。短い式で再実行してください。",
        "The XPath expression is too long. Use a shorter expression.",
      );
    case "namespace-limit":
      return tr(
        "名前空間の設定が長すぎます。使う接頭辞だけを指定してください。",
        "Namespace bindings are too long. Keep only the prefixes you use.",
      );
    case "namespaces":
      return tr(
        "名前空間を「接頭辞=URI」で指定してください。同じ接頭辞は1回使えます。",
        "Enter namespaces as prefix=URI. Use each prefix once.",
      );
    case "namespace-reserved":
      return tr(
        "評価器の接頭辞と重複しています。別の接頭辞を指定し、式も変更してください。",
        "A prefix conflicts with a built-in prefix. Pick another prefix and update the expression.",
      );
    case "doctype":
      return tr(
        "DOCTYPE を含む XML は評価できません。",
        "XPath evaluation requires XML without a DOCTYPE.",
      );
    case "xml":
      return tr(
        "XML の構文を修正して再実行してください。",
        "Correct the XML syntax and evaluate again.",
      );
    case "query":
      return tr(
        "XPath 式を評価できません。式と名前空間を確認してください。",
        "Could not evaluate the XPath expression. Check its syntax and namespaces.",
      );
    case "function":
      return tr(
        "関数を使用できません。関数名、引数の数、名前空間を確認してください。",
        "This function is unavailable. Check the name, argument count, and namespace.",
      );
    case "extension":
      return tr(
        "拡張関数や名前から関数を取得する式は評価できません。",
        "Extension functions and dynamic function lookup are unavailable.",
      );
    case "result-type":
      return tr(
        "ノード、テキスト、数値、真偽値として表示できる結果を返してください。",
        "Use an expression whose results can be displayed as nodes, text, numbers, or booleans.",
      );
  }
}
