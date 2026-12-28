import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import { editorAction, editorPanel } from "./editorStyles.ts";
import {
  MAX_CODE_PATTERN_QUERY_CODE_UNITS,
  MAX_CODE_PATTERN_SOURCE_CODE_UNITS,
  type CodePatternError,
  type CodePatternMatch,
  type CodePatternQuery,
  type CodePatternResult,
} from "./codePatternQuery.ts";
import CodePatternWorker from "./codePattern.worker.ts?worker";

const CODE_PATTERN_TIMEOUT_MS = 5_000;

type Position = { line: number; column: number };
type SourceVersion = { model: editor.ITextModel; version: number };
type ViewError = CodePatternError | "changed" | "unavailable" | "timeout";
type View =
  | { pending: true }
  | { error: ViewError }
  | {
      source: SourceVersion;
      matches: (Position & CodePatternMatch)[];
      limited: boolean;
    };

export function codePatternLabel() {
  return tr("構文検索", "Code pattern search");
}

export function CodePatternPanel({
  id,
  editorRef,
  language,
  path,
  jump,
  close,
}: {
  id: string;
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>;
  language: CodePatternQuery["language"];
  path: string;
  jump: (position: Position) => void;
  close: () => void;
}) {
  const hintId = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const stopSearch = useRef<(() => void) | undefined>(undefined);
  const [pattern, setPattern] = useState("");
  const [view, setView] = useState<View>();
  const pending = !!view && "pending" in view;

  useLayoutEffect(() => {
    input.current?.focus();
    const pane = editorRef.current;
    function invalidate() {
      stopSearch.current?.();
      setView((previous) => (previous ? { error: "changed" } : undefined));
    }
    const contentChange = pane?.onDidChangeModelContent(invalidate);
    const modelChange = pane?.onDidChangeModel(invalidate);
    return () => {
      contentChange?.dispose();
      modelChange?.dispose();
      stopSearch.current?.();
    };
  }, [editorRef]);

  function isCurrent(source: SourceVersion) {
    const model = editorRef.current?.getModel();
    return model === source.model && model.getVersionId() === source.version;
  }

  function run() {
    if (stopSearch.current || !pattern.trim()) return;
    const model = editorRef.current?.getModel();
    if (!model) {
      setView({ error: "unavailable" });
      return;
    }
    if (pattern.length > MAX_CODE_PATTERN_QUERY_CODE_UNITS) {
      setView({ error: "pattern-limit" });
      return;
    }
    if (model.getValueLength() > MAX_CODE_PATTERN_SOURCE_CODE_UNITS) {
      setView({ error: "source-limit" });
      return;
    }
    const source = { model, version: model.getVersionId() };
    let worker: Worker;
    try {
      worker = new CodePatternWorker();
    } catch {
      setView({ error: "unavailable" });
      return;
    }
    const deadline = performance.now() + CODE_PATTERN_TIMEOUT_MS;
    const timer = setTimeout(
      () => finish({ error: "timeout" }),
      CODE_PATTERN_TIMEOUT_MS,
    );
    function cancel() {
      stopSearch.current = undefined;
      clearTimeout(timer);
      worker.terminate();
    }
    function finish(result: CodePatternResult | { error: ViewError }) {
      if (stopSearch.current !== cancel) return;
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
    stopSearch.current = cancel;
    worker.onmessage = ({ data }: MessageEvent<CodePatternResult>) =>
      finish(data);
    worker.onerror = (event) => {
      event.preventDefault();
      finish({ error: "unavailable" });
    };
    worker.onmessageerror = () => finish({ error: "unavailable" });
    setView({ pending: true });
    try {
      worker.postMessage({
        text: model.getValue(),
        pattern,
        language,
        path,
      } satisfies CodePatternQuery);
    } catch {
      finish({ error: "unavailable" });
    }
  }

  return (
    <section id={id} aria-label={codePatternLabel()} className={editorPanel}>
      <div
        role="presentation"
        onKeyDown={(event) => {
          if (
            event.key !== "Escape" ||
            composing.current ||
            isCompositionKey(event.nativeEvent)
          )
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
            run();
          }}
        >
          <label className="grid min-w-40 flex-1 gap-1">
            {tr("コード例", "Code example")}
            <textarea
              ref={input}
              rows={2}
              aria-describedby={hintId}
              spellCheck={false}
              placeholder="report($value$)"
              onCompositionStart={() => {
                composing.current = true;
              }}
              onCompositionEnd={() => {
                composing.current = false;
              }}
              onBlur={() => {
                composing.current = false;
              }}
              onKeyDown={(event) => {
                if (
                  event.key !== "Enter" ||
                  !(event.ctrlKey || event.metaKey) ||
                  composing.current ||
                  isCompositionKey(event.nativeEvent)
                )
                  return;
                event.preventDefault();
                run();
              }}
              value={pattern}
              className="min-w-0 resize-y rounded border border-grove-line bg-[#121514] px-2 py-1 font-mono text-[#d7dfdb]"
              onChange={(event) => {
                stopSearch.current?.();
                setPattern(event.currentTarget.value);
                setView(undefined);
              }}
            />
          </label>
          <button
            className={`${editorAction} aria-disabled:opacity-55`}
            type="submit"
            aria-keyshortcuts="Control+Enter Meta+Enter"
            aria-disabled={pending || undefined}
            disabled={!pattern.trim()}
          >
            {tr("検索", "Find")}
          </button>
          <button className={editorAction} type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </form>
        <p id={hintId} className="mt-1 mb-0 text-grove-dim">
          {tr(
            "同じ $name$ には同じ構文が入ります。$_$ は出てくるたびに個別に照合します。",
            "Use $name$ for a variable part. Repeated names match the same syntax. Each $_$ matches independently.",
          )}
        </p>
        {pending && (
          <output className="mt-2 block">{tr("検索中…", "Searching…")}</output>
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
                    `先頭 ${view.matches.length} 件を表示しています。コード例で絞り込めます。`,
                    `Showing the first ${view.matches.length} results. Refine the code example to narrow them down.`,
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
                aria-label={tr("構文検索の結果", "Code pattern matches")}
                className="m-0 list-none p-0"
              >
                {view.matches.map((match, index) => (
                  <li
                    key={`${match.offset}:${index}`}
                    className="border-t border-grove-line"
                  >
                    <button
                      className="grid w-full gap-0.5 rounded px-1 py-1.5 text-left hover:bg-[#29342e] focus-visible:outline focus-visible:outline-[#58c794]"
                      type="button"
                      onClick={() => {
                        if (isCurrent(view.source)) jump(match);
                        else setView({ error: "changed" });
                      }}
                    >
                      <span className="text-grove-dim">
                        {tr(
                          `${match.line} 行・${match.column} 列`,
                          `Line ${match.line}, column ${match.column}`,
                        )}
                      </span>
                      <code className="wrap-anywhere whitespace-pre-wrap text-[#d7dfdb]">
                        {match.preview}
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
    case "unavailable":
      return tr(
        "検索を完了できませんでした。もう一度検索してください。",
        "The search could not finish. Try again.",
      );
    case "timeout":
      return tr(
        "検索が時間切れになりました。コード例を絞り込んでください。",
        "The search timed out. Refine the code example and try again.",
      );
    case "pattern-limit":
      return tr(
        "コード例が長すぎます。短いコード例で検索してください。",
        "The code example is too long. Shorten it and try again.",
      );
    case "source-limit":
      return tr(
        "本文が大きすぎます。小さいファイルを開いて検索してください。",
        "The file is too large. Open a smaller file and search again.",
      );
    case "changed":
      return tr(
        "本文が変わりました。もう一度検索してください。",
        "The file changed. Search again.",
      );
    case "pattern":
      return tr(
        "コード例の構文を確認してください。",
        "Check the syntax of the code example.",
      );
    case "source":
      return tr(
        "ファイルの構文を確認してください。",
        "Check the syntax of the file.",
      );
  }
}
