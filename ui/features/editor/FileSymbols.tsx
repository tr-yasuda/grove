import { FileAction } from "./FileActionBar.tsx";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { editor } from "monaco-editor/editor/editor.api.js";
import { tr } from "../../shared/ja.ts";
import { call } from "../../shared/bridge.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import {
  cancelWebpackLookupOnAbort,
  mightSelectModule,
  webpackImportDefinition,
} from "./webpackImportDefinition.ts";
import type { WebpackAliasResult } from "../../../src/modules/webpack/contracts.ts";
import { editorAction, editorError, editorPanel } from "./editorStyles.ts";
import {
  findSymbols,
  isSymbolSource,
  type SymbolLookup,
  type SymbolMatch,
  type SymbolResults,
} from "./symbols.ts";

type WebpackMatch = Extract<WebpackAliasResult, { status: "found" }>;

type Lookup = { kind: SymbolLookup; word: string } & (
  | { status: "pending" }
  | { status: "failed"; message: string }
  | {
      status: "webpack";
      result: WebpackMatch;
      version: number;
      movementError?: string;
    }
  | {
      status: "complete";
      result: SymbolResults;
      version: number;
      movementError?: string;
    }
);

const label = {
  definition: tr("定義", "Definition"),
  references: tr("参照", "References"),
};
const cursorHint = tr(
  "調べたい名前にカーソルを置いてください。",
  "Place the cursor on the name to look up.",
);

export function useFileSymbols(
  session: string,
  path: string,
  files: readonly string[] | undefined,
  pane: React.RefObject<editor.IStandaloneCodeEditor | null>,
  openLocation: OpenEditorLocation,
  savedText: React.RefObject<string>,
) {
  const [state, setState] = useState<{
    session: string;
    path: string;
    files: readonly string[];
    lookup: Lookup;
  }>();
  const lookup =
    state?.session === session && state.path === path && state.files === files
      ? state.lookup
      : undefined;
  const request = useRef<AbortController | undefined>(undefined);
  const movement = useRef<AbortController | undefined>(undefined);
  const resultsPanel = useRef<HTMLElement>(null);
  const movementAlert = useRef<HTMLParagraphElement>(null);
  const focusResults = useRef(false);
  const clear = useCallback(() => {
    request.current?.abort();
    setState(undefined);
  }, []);
  const close = useCallback(() => {
    clear();
    pane.current?.focus();
  }, [clear, pane]);
  useLayoutEffect(() => () => request.current?.abort(), [files, path, session]);
  useLayoutEffect(() => {
    const panel = resultsPanel.current;
    if (!panel) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      close();
    }
    panel.addEventListener("keydown", onKeyDown);
    if (focusResults.current) {
      focusResults.current = false;
      panel.focus();
    }
    movementAlert.current?.scrollIntoView({ block: "nearest" });
    return () => panel.removeEventListener("keydown", onKeyDown);
  }, [lookup, close]);

  async function search(kind: SymbolLookup) {
    const codeEditor = pane.current;
    const model = codeEditor?.getModel();
    const position = codeEditor?.getPosition();
    if (
      !codeEditor ||
      !model ||
      !position ||
      !files ||
      codeEditor.getDomNode()?.closest("[data-editor-composing]") ||
      codeEditor.getOption(editor.EditorOption.readOnly)
    )
      return;
    const setLookup = (lookup: Lookup) =>
      setState({ session, path, files, lookup });
    request.current?.abort();
    const pending = new AbortController();
    request.current = pending;
    const symbol = model.getWordAtPosition(position);
    focusResults.current = true;
    const checkWebpack =
      kind === "definition" && mightSelectModule(model, position);
    if (!symbol && !checkWebpack) {
      setLookup({
        kind,
        word: "",
        status: "failed",
        message: cursorHint,
      });
      return;
    }
    const word = symbol?.word ?? "";
    const version = model.getVersionId();
    setLookup({ kind, word, status: "pending" });
    try {
      if (checkWebpack) {
        const webpack = await webpackImportDefinition(
          session,
          path,
          model,
          position,
          savedText.current,
          pending.signal,
        );
        if (
          pending.signal.aborted ||
          codeEditor.getModel() !== model ||
          model.getVersionId() !== version
        )
          return;
        if (webpack) {
          if (webpack.status === "error")
            setLookup({
              kind,
              word,
              status: "failed",
              message: webpack.message,
            });
          else
            setLookup({
              kind,
              word: webpack.specifier,
              status: "webpack",
              result: webpack,
              version,
            });
          return;
        }
      }
      if (!symbol) {
        setLookup({ kind, word, status: "failed", message: cursorHint });
        return;
      }
      const result = await findSymbols({
        lookup: kind,
        session,
        path,
        files,
        text: model.getValue(),
        offset: model.getOffsetAt(position),
        signal: pending.signal,
      });
      if (!pending.signal.aborted)
        setLookup({ kind, word, status: "complete", result, version });
    } catch (error) {
      if (pending.signal.aborted) return;
      const message =
        error instanceof DOMException && error.name === "TimeoutError"
          ? tr("検索が時間切れになりました。", "The search timed out.")
          : error instanceof Error
            ? error.message
            : tr("検索できませんでした。", "Search failed.");
      setLookup({ kind, word, status: "failed", message });
    }
  }

  async function reveal(
    lookup: Extract<Lookup, { status: "complete" | "webpack" }>,
    symbolMatch?: SymbolMatch,
  ) {
    const codeEditor = pane.current;
    const searchSignal = request.current?.signal;
    const model = codeEditor?.getModel();
    if (!codeEditor || !model || !searchSignal || searchSignal.aborted) return;
    movement.current?.abort();
    const moving = new AbortController();
    movement.current = moving;
    const signal = AbortSignal.any([searchSignal, moving.signal]);
    const isCurrent = () =>
      !signal.aborted &&
      pane.current === codeEditor &&
      !codeEditor.getDomNode()?.closest("[data-editor-composing]") &&
      codeEditor.getModel() === model &&
      model.getVersionId() === lookup.version;
    if (!isCurrent()) return;
    const reportStaleResult = (message: string) => {
      if (!isCurrent()) return;
      setState((current) =>
        current?.lookup === lookup
          ? { ...current, lookup: { ...lookup, movementError: message } }
          : current,
      );
    };
    if (lookup.status === "webpack") {
      const target = lookup.result;
      const requestId = crypto.randomUUID();
      const stop = cancelWebpackLookupOnAbort(session, requestId, signal);
      await openLocation(
        {
          session,
          path: target.path,
          line: 1,
          column: 1,
          version: target.version,
          sourceFile: { path, version: target.sourceVersion },
          webpackAlias: {
            requestId,
            specifier: target.specifier,
            configPath: target.configPath,
            configVersion: target.configVersion,
          },
        },
        undefined,
        signal,
        reportStaleResult,
      ).finally(stop);
      return;
    }
    const match = symbolMatch;
    if (!match) return;
    const symbolConfigs = lookup.result.configVersions;
    const symbolMissingSources = lookup.result.missingSources;
    if (match.path !== path) {
      if (match.fileVersion === undefined) return;
      await openLocation(
        {
          session,
          path: match.path,
          line: match.line,
          column: match.column,
          version: match.fileVersion,
          symbolConfigs,
          symbolMissingSources,
        },
        match.excerpt,
        signal,
        reportStaleResult,
      );
      return;
    }

    let unchanged;
    try {
      unchanged = await call(
        "verifySymbolConfigs",
        session,
        symbolConfigs,
        symbolMissingSources,
      );
    } catch {
      unchanged = false;
    }
    if (!unchanged) {
      reportStaleResult(
        tr(
          "TypeScript の検索範囲を確認できませんでした。再検索してください。",
          "Could not verify the TypeScript search scope. Search again.",
        ),
      );
      return;
    }
    if (!isCurrent()) return;
    const position = { lineNumber: match.line, column: match.column };
    codeEditor.setPosition(position);
    codeEditor.revealPositionInCenterIfOutsideViewport(position);
    close();
  }

  const toolbar = files && isSymbolSource(path) && (
    <>
      <FileAction terms="定義を調べる Find definition">
        <button
          className={editorAction}
          type="button"
          onClick={() => void search("definition")}
          aria-label={tr("定義を調べる", "Find definition")}
        >
          {label.definition}
        </button>
      </FileAction>
      <FileAction terms="参照を調べる Find references">
        <button
          className={editorAction}
          type="button"
          onClick={() => void search("references")}
          aria-label={tr("参照を調べる", "Find references")}
        >
          {label.references}
        </button>
      </FileAction>
    </>
  );
  const panel = lookup && (
    <section
      aria-label={tr("シンボルの検索結果", "Symbol results")}
      className={`${editorPanel} focus-visible:outline-solid focus-visible:outline-grove-line focus-visible:outline-offset-[-2px]`}
      ref={resultsPanel}
      tabIndex={-1}
    >
      <div className="flex min-w-0 items-start justify-between gap-[8px]">
        <h3 className="m-0 min-w-0 py-[4px] text-[12px] font-semibold text-[#d7dfdb]">
          {label[lookup.kind]}{" "}
          {lookup.word && <code className="wrap-anywhere">{lookup.word}</code>}
        </h3>
        <button className={editorAction} type="button" onClick={close}>
          {tr("閉じる", "Close")}
        </button>
      </div>
      {(lookup.status === "complete" || lookup.status === "webpack") &&
        lookup.movementError && (
          <p className={`m-0 ${editorError}`} ref={movementAlert} role="alert">
            {lookup.movementError}
          </p>
        )}
      {lookup.status === "complete" ? (
        <MatchList
          result={lookup.result}
          currentPath={path}
          onReveal={(match) => void reveal(lookup, match)}
        />
      ) : lookup.status === "webpack" ? (
        <>
          <output className="mb-[6px] block wrap-anywhere">
            {tr("Webpack 設定", "Webpack configuration")} ·{" "}
            {lookup.result.configPath}
          </output>
          <div className="flex flex-wrap items-center justify-between gap-x-[8px] rounded-[4px] bg-[#1b241f] px-[8px] py-[5px] text-[#9fcbb5]">
            <code className="min-w-0 wrap-anywhere">
              {lookup.result.path}:1:1
            </code>
            <button
              type="button"
              aria-label={lineLabel(lookup.result.path + ":1:1")}
              className={editorAction}
              onClick={() => void reveal(lookup)}
            >
              {tr("行へ移動", "Go to line")}
            </button>
          </div>
        </>
      ) : (
        <output className="my-[4px] block">
          {lookup.status === "failed"
            ? lookup.message
            : tr("検索中…", "Searching…")}
        </output>
      )}
    </section>
  );
  return { toolbar, panel, clear };
}

function lineLabel(location: string) {
  return tr(`${location} の行へ移動`, `Go to ${location}`);
}

function MatchList({
  result,
  currentPath,
  onReveal,
}: {
  result: SymbolResults;
  currentPath: string;
  onReveal: (match: SymbolMatch) => void;
}) {
  const scope = result.configPath ?? result.directory ?? currentPath;
  return (
    <>
      <output className="mt-0 mb-[6px] block">
        <span>
          {tr("検索範囲", "Scope")} · {scope || tr("作業ツリー", "Worktree")}
        </span>
        {result.total > result.matches.length && (
          <span className="ml-[8px]">
            {tr(
              `${result.total}件中${result.matches.length}件を表示`,
              `Showing ${result.matches.length} of ${result.total}`,
            )}
          </span>
        )}
        {result.unreadable > 0 && (
          <span className="block">
            {tr(
              `読み込めなかった ${result.unreadable} ファイルを省いて表示しています。`,
              `Results exclude ${result.unreadable} unreadable file(s).`,
            )}
          </span>
        )}
        {result.caseConflicts > 0 && (
          <span className="block">
            {tr(
              `ファイル名やフォルダー名が大文字・小文字だけ異なる ${result.caseConflicts} ファイルを省いています。`,
              `Results exclude ${result.caseConflicts} files with case conflicts in their paths.`,
            )}
          </span>
        )}
        <span className="block">
          {tr(
            "外部パッケージとブラウザーのグローバルは検索範囲外です。",
            "External packages and browser globals are outside this scope.",
          )}
        </span>
        {result.total === 0 && (
          <span className="block">
            {result.configPath && result.unreadable + result.caseConflicts > 0
              ? tr(
                  "読み込めないファイルがあるため、結果を確定できません。",
                  "Could not determine the result because some files are unavailable.",
                )
              : tr(
                  "該当する箇所が見つかりませんでした。",
                  "No matching locations found.",
                )}
          </span>
        )}
      </output>
      <ul className="m-0 list-none space-y-[6px] p-0">
        {result.matches.map((match) => {
          const { path, line, column, excerpt, previousLine, nextLine } = match;
          const location = `${path}:${line}:${column}`;
          return (
            <li
              key={location}
              className="rounded-[4px] bg-[#1b241f] px-[8px] py-[5px]"
            >
              <div className="flex flex-wrap items-center justify-between gap-x-[8px] text-[#9fcbb5]">
                <code>{location}</code>
                <button
                  type="button"
                  aria-label={lineLabel(location)}
                  className={editorAction}
                  onClick={() => onReveal(match)}
                >
                  {tr("行へ移動", "Go to line")}
                </button>
              </div>
              <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-[8px] gap-y-[1px] font-mono leading-[18px] text-[#a8b6ae]">
                {previousLine !== undefined && (
                  <>
                    <span aria-hidden="true">{line - 1}</span>
                    <code className="whitespace-pre-wrap">{previousLine}</code>
                  </>
                )}
                <span aria-hidden="true" className="text-[#d7dfdb]">
                  {line}
                </span>
                <code className="whitespace-pre-wrap text-[#d7dfdb]">
                  {excerpt.before}
                  <mark className="rounded-[2px] bg-[#2b523f] text-[#e5f1e9]">
                    {excerpt.match}
                  </mark>
                  {excerpt.after}
                </code>
                {nextLine !== undefined && (
                  <>
                    <span aria-hidden="true">{line + 1}</span>
                    <code className="whitespace-pre-wrap">{nextLine}</code>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
