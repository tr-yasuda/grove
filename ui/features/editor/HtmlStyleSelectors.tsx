import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { call } from "../../shared/bridge.ts";
import { Search } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { editorAction, editorError, editorPanel } from "./editorStyles.ts";
import { textVersion } from "./textVersion.ts";
import { searchHtmlStyles } from "./htmlStyleSearch.ts";
import type { HtmlStyleMatches, StylesheetMatch } from "./htmlStyleMatches.ts";

type Results = HtmlStyleMatches | { kind: "loading" | "failed" };

export function useHtmlStyleSelectors(
  session: string,
  path: string,
  savedSource: string,
  enabled: boolean,
  pane: RefObject<editor.IStandaloneCodeEditor | null>,
  openLocation: OpenEditorLocation,
) {
  const context = useMemo(
    () => ({ session, path, savedSource, enabled }),
    [session, path, savedSource, enabled],
  );
  const pending = useRef<AbortController | undefined>(undefined);
  const opening = useRef<AbortController | undefined>(undefined);
  const panel = useRef<HTMLElement>(null);
  const [result, setResult] = useState<{
    context: typeof context;
    view: Results;
    error?: string;
  }>();
  const shown = result?.context === context ? result : undefined;
  const title = tr("CSS セレクターを探す", "Find CSS selectors");
  const close = useCallback(() => {
    pending.current?.abort();
    setResult(undefined);
    pane.current?.focus();
  }, [pane]);
  useLayoutEffect(() => () => pending.current?.abort(), [context]);
  useLayoutEffect(() => {
    const results = panel.current;
    if (!results) return;
    if (shown?.view.kind === "loading") results.focus();

    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || isCompositionKey(event)) return;
      event.stopPropagation();
      close();
    }
    results.addEventListener("keydown", escape);
    return () => results.removeEventListener("keydown", escape);
  }, [shown?.view.kind, close]);

  async function search() {
    const activeEditor = pane.current;
    const model = activeEditor?.getModel();
    const position = activeEditor?.getPosition();
    if (!model || !position) return;
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    const changes = model.onDidChangeContent(() => {
      request.abort();
      setResult(undefined);
    });
    request.signal.addEventListener("abort", () => changes.dispose(), {
      once: true,
    });
    const show = (view: Results) => {
      if (!request.signal.aborted) setResult({ context, view });
    };

    show({ kind: "loading" });
    try {
      const source = model.getValue();
      const cursor = model.getOffsetAt(position);
      const view = await searchHtmlStyles(
        { source, path, cursor },
        (stylesheet, maxBytes) => call("read", session, stylesheet, maxBytes),
        request.signal,
      );
      show(view);
    } catch {
      show({ kind: "failed" });
    }
  }

  async function open(match: StylesheetMatch) {
    const request = pending.current;
    if (!request || request.signal.aborted) return;
    opening.current?.abort();
    const { line, column, version } = match;
    if (version === undefined) {
      pane.current?.setPosition({ lineNumber: line, column });
      pane.current?.revealPositionInCenterIfOutsideViewport({
        lineNumber: line,
        column,
      });
      close();
      return;
    }
    const selection = new AbortController();
    opening.current = selection;
    const signal = AbortSignal.any([request.signal, selection.signal]);
    const showOpenError = (error: string) => {
      if (!signal.aborted)
        setResult((current) =>
          current?.context === context ? { ...current, error } : current,
        );
    };
    try {
      const sourceVersion = await textVersion(savedSource);
      if (signal.aborted) return;
      const didOpen = await openLocation(
        {
          session,
          path: match.path,
          line,
          column,
          version,
          sourceFile: { path, version: sourceVersion },
        },
        undefined,
        signal,
        showOpenError,
      );
      if (didOpen && !signal.aborted) {
        request.abort();
        setResult(undefined);
      }
    } catch {
      showOpenError(
        tr(
          "移動先を確認できませんでした。",
          "Could not verify the destination.",
        ),
      );
    }
  }

  if (!enabled) return {};
  const view = shown?.view;
  return {
    toolbar: (
      <button
        type="button"
        className={editorAction}
        title={title}
        aria-label={title}
        aria-expanded={!!view}
        onClick={() => (view ? close() : void search())}
      >
        <Search size={14} aria-hidden="true" />
        <span data-file-action-label className="@max-[640px]:sr-only">
          {title}
        </span>
      </button>
    ),
    panel: view && (
      <section
        ref={panel}
        aria-label={title}
        aria-busy={view.kind === "loading"}
        className={editorPanel}
        tabIndex={-1}
      >
        <div className="bar justify-between">
          {view.kind === "matches" && <code>{view.className}</code>}
          <button
            type="button"
            className={`${editorAction} ms-auto`}
            onClick={close}
          >
            {tr("閉じる", "Close")}
          </button>
        </div>
        <div aria-live="polite">
          {view.kind === "loading" && (
            <output>{tr("探しています…", "Finding selectors…")}</output>
          )}
          {view.kind === "noClass" && (
            <p>
              {tr(
                "class 属性のクラス名にカーソルを置いてください。",
                "Place the cursor on a class name in a class attribute.",
              )}
            </p>
          )}
          {view.kind === "large" && (
            <p role="alert" className={editorError}>
              {tr(
                "HTML の本文が検索上限を超えています。",
                "The HTML document exceeds the search limit.",
              )}
            </p>
          )}
          {view.kind === "failed" && (
            <p role="alert" className={editorError}>
              {tr(
                "セレクターの検索に失敗しました。",
                "Could not find CSS selectors.",
              )}
            </p>
          )}
          {view.kind === "matches" && view.matches.length > 0 && (
            <span className="sr-only">
              {tr(
                `候補が ${view.matches.length} 件見つかりました。`,
                `Found ${view.matches.length} ${view.matches.length === 1 ? "match" : "matches"}.`,
              )}
            </span>
          )}
          {view.kind === "matches" && !view.matches.length && (
            <p>
              {tr(
                "検索したスタイルに該当するクラスセレクターはありません。",
                "No matching class selectors in the styles searched.",
              )}
            </p>
          )}
          {view.kind === "matches" && view.partial && (
            <p>
              {tr(
                "検索できなかったスタイルがあるか、検索上限に達しました。",
                "Some styles could not be searched, or the search limit was reached.",
              )}
            </p>
          )}
          {shown?.error && (
            <p role="alert" className={editorError}>
              {shown.error}
            </p>
          )}
        </div>
        {view.kind === "matches" && view.matches.length > 0 && (
          <ul className="m-0 list-none p-0">
            {view.matches.map((match) => (
              <li key={JSON.stringify([match.path, match.line, match.column])}>
                <button
                  type="button"
                  className={`${editorAction} max-w-full !h-auto min-h-[25px] flex-wrap text-left wrap-anywhere`}
                  onClick={() => void open(match)}
                >
                  <span>
                    {match.path}:{match.line}:{match.column}
                  </span>
                  <code>{match.selector}</code>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    ),
  };
}
