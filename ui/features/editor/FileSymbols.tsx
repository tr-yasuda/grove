import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { editor } from "monaco-editor/editor/editor.api.js";
import { tr } from "../../shared/ja.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { editorAction, editorPanel } from "./editorStyles.ts";
import {
  findSymbols,
  isSymbolSource,
  type SymbolLookup,
  type SymbolMatch,
  type SymbolResults,
} from "./symbols.ts";

type Lookup = { kind: SymbolLookup; word: string } & (
  | { status: "pending" }
  | { status: "failed"; message: string }
  | { status: "complete"; result: SymbolResults; version: number }
);

const label = {
  definition: tr("定義", "Definition"),
  references: tr("参照", "References"),
};

export function useFileSymbols(
  session: string,
  path: string,
  files: readonly string[] | undefined,
  pane: React.RefObject<editor.IStandaloneCodeEditor | null>,
  openLocation: OpenEditorLocation,
) {
  const [state, setState] = useState<{
    files: readonly string[];
    lookup: Lookup;
  }>();
  const lookup = state && state.files === files ? state.lookup : undefined;
  const request = useRef<AbortController | undefined>(undefined);
  const resultsPanel = useRef<HTMLElement>(null);
  const focusResults = useRef(false);
  const clear = useCallback(() => {
    request.current?.abort();
    setState(undefined);
  }, []);
  const close = useCallback(() => {
    clear();
    pane.current?.focus();
  }, [clear, pane]);
  useLayoutEffect(() => () => request.current?.abort(), [files]);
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
      codeEditor.getOption(editor.EditorOption.readOnly)
    )
      return;
    const setLookup = (lookup: Lookup) => setState({ files, lookup });
    request.current?.abort();
    const pending = new AbortController();
    request.current = pending;
    const symbol = model.getWordAtPosition(position);
    focusResults.current = true;
    if (!symbol) {
      setLookup({
        kind,
        word: "",
        status: "failed",
        message: tr(
          "調べたい名前にカーソルを置いてください。",
          "Place the cursor on the name to look up.",
        ),
      });
      return;
    }
    const word = symbol.word;
    const version = model.getVersionId();
    setLookup({ kind, word, status: "pending" });
    try {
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

  function reveal(match: SymbolMatch, version: number) {
    const codeEditor = pane.current;
    if (!codeEditor || codeEditor.getModel()?.getVersionId() !== version)
      return;
    if (match.path !== path) {
      const signal = request.current?.signal;
      if (match.fileVersion === undefined || !signal) return;
      void openLocation(
        {
          session,
          path: match.path,
          line: match.line,
          column: match.column,
          version: match.fileVersion,
        },
        match.excerpt,
        signal,
      );
      return;
    }
    const position = { lineNumber: match.line, column: match.column };
    codeEditor.setPosition(position);
    codeEditor.revealPositionInCenterIfOutsideViewport(position);
    close();
  }

  const toolbar = files && isSymbolSource(path) && (
    <>
      <button
        className={editorAction}
        type="button"
        onClick={() => void search("definition")}
        aria-label={tr("定義を調べる", "Find definition")}
      >
        {label.definition}
      </button>
      <button
        className={editorAction}
        type="button"
        onClick={() => void search("references")}
        aria-label={tr("参照を調べる", "Find references")}
      >
        {label.references}
      </button>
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
          {label[lookup.kind]} {lookup.word && <code>{lookup.word}</code>}
        </h3>
        <button className={editorAction} type="button" onClick={close}>
          {tr("閉じる", "Close")}
        </button>
      </div>
      {lookup.status === "complete" ? (
        <MatchList
          result={lookup.result}
          currentPath={path}
          onReveal={(match) => reveal(match, lookup.version)}
        />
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

function MatchList({
  result,
  currentPath,
  onReveal,
}: {
  result: SymbolResults;
  currentPath: string;
  onReveal: (match: SymbolMatch) => void;
}) {
  const scope = result.directory ?? currentPath;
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
            "相対 import を解析します。パス別名とブラウザーのグローバルは対象外です。",
            "Relative imports only. Path aliases and browser globals are outside this scope.",
          )}
        </span>
        {result.total === 0 && (
          <span className="block">
            {tr(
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
                  aria-label={tr(`${location} の行へ移動`, `Go to ${location}`)}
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
