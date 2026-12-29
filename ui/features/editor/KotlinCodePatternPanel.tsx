import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type {
  KotlinPatternResult,
  KotlinPatternSpan,
} from "../../../src/modules/kotlin/codePatternContract.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import { editorAction, editorPanel } from "./editorStyles.ts";

const MAX_SOURCE_BYTES = 1024 * 1024;
const MAX_QUERY_BYTES = 8 * 1024;
const PREVIEW_CHARACTERS = 160;

type PatternError = Exclude<KotlinPatternResult, { kind: "matches" }>["kind"];
type SearchView =
  | { kind: "searching" }
  | { kind: "error"; error: PatternError }
  | {
      kind: "matches";
      model: editor.ITextModel;
      version: number;
      matches: KotlinPatternSpan[];
      limited: boolean;
    };

export const kotlinCodePatternLabel = tr("構文検索", "Code pattern search");

function errorMessage(error: PatternError) {
  switch (error) {
    case "inputLimit":
      return tr(
        "本文は 1 MiB、検索式は 8 KiB までです。",
        "The limit is 1 MiB for the file and 8 KiB for the expression.",
      );
    case "querySyntax":
      return tr(
        "Kotlin の式を一つ入力してください。変数は式を置ける位置に使えます。",
        "Enter one valid Kotlin expression. Put variables where an expression is allowed.",
      );
    case "sourceSyntax":
      return tr(
        "本文に構文エラーがあります。修正してもう一度検索してください。",
        "Fix the syntax errors in the file and search again.",
      );
    case "unavailable":
      return tr(
        "Grove の起動環境で Kotlin/JVM の kotlinc と JDK の java を確認してください。",
        "Check for Kotlin/JVM's kotlinc and the JDK's java on Grove's PATH.",
      );
    case "temporaryDirectory":
      return tr(
        "TMPDIR に作業ツリーと元のリポジトリの外にある一時ディレクトリを指定して、Grove を起動し直してください。",
        "Set TMPDIR to an existing directory outside the worktree and source repository, then restart Grove.",
      );
    case "changed":
      return tr(
        "本文が変わりました。もう一度検索してください。",
        "The file changed. Search again.",
      );
    case "busy":
      return tr(
        "別の構文検索が終了してから、もう一度検索してください。",
        "Wait for the other code pattern search to finish, then search again.",
      );
    case "cancelled":
      return tr(
        "構文検索を中止しました。",
        "The code pattern search was cancelled.",
      );
    case "timeout":
      return tr(
        "構文検索が時間切れになりました。",
        "The code pattern search timed out.",
      );
    case "failed":
    case "invalidOutput":
    case "outputLimit":
      return tr(
        "構文検索が完了しませんでした。Kotlin/JVM の配布物と JDK を確認してください。",
        "The code pattern search failed. Check the Kotlin/JVM distribution and the JDK.",
      );
  }
}

export function KotlinCodePatternPanel({
  sessionId,
  editorRef,
  close,
}: {
  sessionId: string;
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>;
  close: () => void;
}) {
  const [expression, setExpression] = useState("");
  const [view, setView] = useState<SearchView>();
  const field = useRef<HTMLTextAreaElement>(null);
  const activeRequest = useRef<string>(undefined);

  const cancel = useCallback(() => {
    const request = activeRequest.current;
    if (!request) return;
    activeRequest.current = undefined;
    void call("cancelKotlinCodePattern", request).catch(() => {});
  }, []);

  useLayoutEffect(() => {
    field.current?.focus();
    const pane = editorRef.current;
    function invalidate() {
      cancel();
      setView((previous) => previous && { kind: "error", error: "changed" });
    }
    const content = pane?.onDidChangeModelContent(invalidate);
    const model = pane?.onDidChangeModel(invalidate);
    return () => {
      content?.dispose();
      model?.dispose();
      cancel();
    };
  }, [editorRef, cancel]);

  async function search() {
    if (activeRequest.current || !expression.trim()) return;
    const model = editorRef.current?.getModel();
    if (!model) {
      setView({ kind: "error", error: "changed" });
      return;
    }
    const version = model.getVersionId();
    const text = model.getValue();
    const encoder = new TextEncoder();
    if (
      encoder.encode(text).byteLength > MAX_SOURCE_BYTES ||
      encoder.encode(expression).byteLength > MAX_QUERY_BYTES
    ) {
      setView({ kind: "error", error: "inputLimit" });
      return;
    }
    const request = crypto.randomUUID();
    activeRequest.current = request;
    setView({ kind: "searching" });
    const result = await call(
      "searchKotlinCodePattern",
      sessionId,
      request,
      text,
      expression,
    ).catch(() => ({ kind: "failed" }) as const);
    if (activeRequest.current !== request) return;
    activeRequest.current = undefined;
    if (
      editorRef.current?.getModel() !== model ||
      model.getVersionId() !== version
    ) {
      setView({ kind: "error", error: "changed" });
      return;
    }
    setView(
      result.kind === "matches"
        ? { ...result, model, version }
        : { kind: "error", error: result.kind },
    );
  }

  function reveal(
    match: KotlinPatternSpan,
    current: Extract<SearchView, { kind: "matches" }>,
  ) {
    const pane = editorRef.current;
    const model = pane?.getModel();
    if (
      !pane ||
      model !== current.model ||
      model.getVersionId() !== current.version
    ) {
      setView({ kind: "error", error: "changed" });
      return;
    }
    const start = model.getPositionAt(match.start);
    const end = model.getPositionAt(match.end);
    const range = {
      startLineNumber: start.lineNumber,
      startColumn: start.column,
      endLineNumber: end.lineNumber,
      endColumn: end.column,
    };
    pane.setSelection(range);
    pane.revealRangeInCenterIfOutsideViewport(range);
    pane.focus();
  }

  return (
    <section aria-label={kotlinCodePatternLabel} className={editorPanel}>
      <div
        role="presentation"
        onKeyDown={(event) => {
          if (isCompositionKey(event.nativeEvent)) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
          } else if (
            event.key === "Enter" &&
            (event.ctrlKey || event.metaKey)
          ) {
            event.preventDefault();
            event.stopPropagation();
            void search();
          }
        }}
      >
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void search();
          }}
        >
          <label className="grid min-w-32 flex-1 gap-1">
            {tr("検索式", "Search expression")}
            <textarea
              ref={field}
              rows={2}
              placeholder="pair($value$, $value$)"
              spellCheck={false}
              className="min-w-0 resize-y rounded border border-grove-line bg-[#121514] px-2 py-1 font-mono text-[#d7dfdb]"
              value={expression}
              onChange={(event) => {
                setExpression(event.currentTarget.value);
                cancel();
                setView(undefined);
              }}
            />
          </label>
          <button
            type="submit"
            className={editorAction}
            disabled={!expression.trim() || view?.kind === "searching"}
          >
            {tr("検索", "Search")}
          </button>
          <button type="button" className={editorAction} onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </form>
        <p className="mt-1 mb-0">
          {tr(
            "$name$ は式に一致します。$callable$() で呼び出し先を照合でき、同じ名前には同じ式が一致します。",
            "$name$ matches an expression. Use $callable$() to match the callee. Reuse a name to match the same expression.",
          )}
        </p>
        {view?.kind === "searching" && (
          <output className="mt-2 block">
            {tr(
              "Kotlin の式を検索しています…",
              "Searching Kotlin expressions…",
            )}
          </output>
        )}
        {view?.kind === "error" && (
          <p role="alert" className="mt-2 mb-0 text-[#ffaaa2]">
            {errorMessage(view.error)}
          </p>
        )}
        {view?.kind === "matches" && (
          <>
            <output className="mt-2 block">
              {view.limited
                ? tr(
                    `先頭 ${view.matches.length} 件を表示しています。検索式で絞り込めます。`,
                    `Showing the first ${view.matches.length} matches. Refine the expression to narrow them down.`,
                  )
                : tr(
                    `${view.matches.length} 件`,
                    view.matches.length === 1
                      ? "1 match"
                      : `${view.matches.length} matches`,
                  )}
            </output>
            {view.matches.length > 0 && (
              <ul
                aria-label={tr("構文検索の結果", "Code pattern matches")}
                className="mt-1 space-y-1"
              >
                {view.matches.map((match) => {
                  const start = view.model.getPositionAt(match.start);
                  const end = view.model.getPositionAt(
                    Math.min(match.end, match.start + PREVIEW_CHARACTERS),
                  );
                  const excerpt = view.model.getValueInRange({
                    startLineNumber: start.lineNumber,
                    startColumn: start.column,
                    endLineNumber: end.lineNumber,
                    endColumn: end.column,
                  });
                  return (
                    <li key={`${match.start}:${match.end}`}>
                      <button
                        type="button"
                        className={`${editorAction} h-auto min-h-[25px] text-left`}
                        onClick={() => reveal(match, view)}
                      >
                        <span className="shrink-0">
                          {start.lineNumber}:{start.column}
                        </span>
                        <code className="min-w-0 wrap-anywhere">
                          {excerpt}
                          {match.end - match.start > PREVIEW_CHARACTERS && "…"}
                        </code>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  );
}
