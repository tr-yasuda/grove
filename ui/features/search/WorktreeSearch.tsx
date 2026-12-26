import {
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { call } from "../../shared/bridge.ts";
import type { WorktreeLocation } from "../../../src/modules/editor/location.ts";
import type {
  SearchTextCursor,
  TextSearch,
} from "../../../src/modules/workspace/searchText.ts";
import { Search } from "../../shared/icons.ts";
import { TextReplacement } from "./TextReplacement.tsx";
import type { ReplacementResult } from "../../../src/modules/workspace/projectReplace.ts";
import type { TodoSearchFilters } from "../../../src/modules/workspace/searchTodos.ts";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import type { EditorLocation } from "../editor/FileEditor.tsx";

export function WorktreeSearch({
  comments,
  session,
  scope,
  worktree,
  error,
  clearError,
  open,
  replacement,
}: {
  comments: boolean;
  session: string;
  scope: string;
  worktree: string;
  error: string;
  clearError: () => void;
  replacement?: {
    writable: boolean;
    editedPath: (paths: string[]) => string | undefined;
    filesChanged: (paths: string[]) => void;
    onBusy: (busy: boolean) => void;
  };
  open: (
    location: WorktreeLocation,
    excerpt?: EditorLocation["excerpt"],
  ) => Promise<boolean>;
}) {
  const [query, setQuery] = useState("");
  const [commentScope, setCommentScope] =
    useState<TodoSearchFilters["scope"]>("worktree");
  const [marker, setMarker] = useState<TodoSearchFilters["marker"]>("all");
  const [report, setReport] = useState<{ query: string; data?: TextSearch }>();
  const [pending, setPending] = useState(false);
  const [opening, setOpening] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [replacementBusy, setReplacementBusy] = useState(false);
  const [searchGeneration, setSearchGeneration] = useState(0);
  const [replacementHistory, setReplacementHistory] =
    useState<ReplacementResult>();
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const historyRequest = useRef(0);
  const [selected, select] = useState(0);
  const composing = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const activeRequest = useRef<string | undefined>(undefined);
  const scanOnOpen = useEffectEvent(() => {
    if (comments) void submit();
  });
  useLayoutEffect(() => {
    scanOnOpen();
    return () => {
      const cancelled = activeRequest.current;
      activeRequest.current = undefined;
      if (cancelled)
        void call("cancelTextSearch", session, cancelled).catch(() => {});
    };
  }, [session, comments]);
  const listId = useId();
  const optionId = (index: number) => listId + "-" + index;
  const response = report?.query === query ? report : undefined;
  const current = response?.data;
  const results = current?.matches ?? [];
  const inputLabel = comments
    ? tr("コメント・パスで絞り込む", "Filter by comment or path")
    : tr("本文を検索", "Search file contents");
  let status = comments
    ? tr(
        "保存済みの JavaScript・TypeScript ファイルからコメントを探します。",
        "Search comments in saved JavaScript and TypeScript files.",
      )
    : tr(
        "この作業ツリーに保存されたファイルを検索します。",
        "Search files saved in this worktree.",
      );
  if (pending) status = tr("検索中…", "Searching…");
  else if (opening)
    status = tr("一致した行を開いています…", "Opening the matching line…");
  else if (current) {
    const count = results.length;
    status =
      count === 0
        ? tr("表示できる一致はありません", "No matches to show")
        : comments
          ? tr(
              `${count} 件のコメント`,
              count === 1 ? "1 comment" : `${count} comments`,
            )
          : tr(
              `${count} 行が一致`,
              count === 1 ? "1 matching line" : `${count} matching lines`,
            );
  }

  async function toggleReplacement() {
    setReplacing(!replacing);
    if (replacing || historyLoaded) return;
    setHistoryLoaded(true);
    const request = ++historyRequest.current;
    try {
      const result = await call("textReplacementStatus", session);
      if (request === historyRequest.current) setReplacementHistory(result);
    } catch {
      if (request === historyRequest.current) setHistoryLoaded(false);
    }
  }

  async function submit(cursor?: SearchTextCursor) {
    if (
      (!comments && !query) ||
      activeRequest.current ||
      opening ||
      replacementBusy ||
      composing.current
    )
      return;
    const request = crypto.randomUUID();
    activeRequest.current = request;
    clearError();
    input.current?.focus();
    setReport(undefined);
    if (!cursor) setSearchGeneration((previous) => previous + 1);
    setPending(true);
    select(0);
    try {
      const data = comments
        ? await call(
            "searchTodos",
            session,
            { scope: commentScope, marker, filter: query },
            cursor,
            request,
          )
        : await call("searchText", session, query, cursor, request);
      if (activeRequest.current === request) setReport({ query, data });
    } catch {
      if (activeRequest.current === request) setReport({ query });
    } finally {
      if (activeRequest.current === request) {
        activeRequest.current = undefined;
        setPending(false);
      }
    }
  }

  async function openResult(index: number) {
    const result = results[index];
    if (!result || opening || composing.current) return;
    const {
      session: resultSession,
      path,
      line,
      column,
      version,
      before,
      match,
      after,
    } = result;
    setOpening(true);
    try {
      await open(
        { session: resultSession, path, line, column, version },
        { before, match, after },
      );
    } finally {
      setOpening(false);
    }
  }

  return (
    <section className="palette" aria-label={inputLabel}>
      <div className="bar gap-[8px]">
        <Search aria-hidden="true" />
        <input
          ref={input}
          className="min-w-0"
          type="text"
          role="combobox"
          aria-label={inputLabel}
          aria-autocomplete="list"
          aria-controls={listId}
          aria-expanded={!replacing && results.length > 0}
          aria-activedescendant={
            !replacing && results.length > 0 ? optionId(selected) : undefined
          }
          autoComplete="off"
          spellCheck={false}
          placeholder={
            comments ? inputLabel : tr("検索する文字列", "Text to find")
          }
          maxLength={512}
          readOnly={opening || replacementBusy}
          value={query}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setReport(undefined);
            select(0);
          }}
          onKeyDown={(event) => {
            if (composing.current || isCompositionKey(event.nativeEvent))
              return;
            if (event.key === "Enter") {
              event.preventDefault();
              if (!replacing && results.length > 0) void openResult(selected);
              else void submit(replacing ? undefined : current?.next);
              return;
            }
            const direction =
              event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
            if (!replacing && direction && results.length > 0) {
              event.preventDefault();
              const next =
                (selected + direction + results.length) % results.length;
              select(next);
              document
                .getElementById(optionId(next))
                ?.scrollIntoView({ block: "nearest" });
            }
          }}
        />
        <button
          type="button"
          onClick={() => void submit()}
          disabled={
            (!comments && !query) || pending || opening || replacementBusy
          }
        >
          {tr("検索", "Search")}
        </button>
      </div>
      <div className="flex min-w-0 items-baseline gap-2 border-b border-grove-line px-4 py-2 text-xs">
        <span className="min-w-0 flex-1 truncate" title={worktree}>
          {scope}
        </span>
        <span className="shrink-0 text-[#acbcb2]">
          {comments
            ? "JavaScript / TypeScript"
            : tr("大文字と小文字を区別", "Case sensitive")}
        </span>
      </div>
      {comments && (
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2 border-b border-grove-line px-4 py-2 text-xs">
          <label className="inline-flex items-baseline gap-2">
            {tr("ファイル", "Files")}
            <select
              className="max-w-none"
              value={commentScope}
              disabled={pending || opening}
              onChange={(event) => {
                setCommentScope(
                  event.currentTarget.value === "changed"
                    ? "changed"
                    : "worktree",
                );
                setReport(undefined);
                select(0);
              }}
            >
              <option value="worktree">
                {tr("作業ツリー全体", "Entire worktree")}
              </option>
              <option value="changed">
                {tr(
                  "セッション開始時からの変更",
                  "Changed since session start",
                )}
              </option>
            </select>
          </label>
          <label className="inline-flex items-baseline gap-2">
            {tr("種類", "Marker")}
            <select
              className="max-w-none"
              value={marker}
              disabled={pending || opening}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setMarker(
                  value === "TODO" || value === "FIXME" ? value : "all",
                );
                setReport(undefined);
                select(0);
              }}
            >
              <option value="all">{tr("すべて", "All")}</option>
              <option>TODO</option>
              <option>FIXME</option>
            </select>
          </label>
        </div>
      )}
      {!comments && replacement && (
        <div className="flex justify-end border-b border-grove-line px-3 py-1 text-xs">
          <button
            type="button"
            disabled={opening || replacementBusy}
            onClick={() => void toggleReplacement()}
          >
            {replacing
              ? tr("一致行を開く", "Open matching lines")
              : tr("置換対象を選ぶ", "Select replacements")}
          </button>
        </div>
      )}
      {replacing && replacement && (
        <TextReplacement
          session={session}
          worktree={worktree}
          query={query}
          rows={results}
          searchPending={pending}
          searchGeneration={searchGeneration}
          last={replacementHistory}
          setLast={(result) => {
            historyRequest.current++;
            setReplacementHistory(result);
          }}
          {...replacement}
          filesChanged={(paths) => {
            setReport(undefined);
            setSearchGeneration((previous) => previous + 1);
            select(0);
            replacement.filesChanged(paths);
          }}
          onBusy={(busy) => {
            setReplacementBusy(busy);
            replacement.onBusy(busy);
          }}
        />
      )}
      <div
        id={listId}
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- Native options cannot display both a path and a highlighted excerpt.
        role="listbox"
        aria-label={tr("本文の一致行", "Matching lines")}
        aria-busy={pending || opening}
        className="results max-h-[50vh] overflow-y-auto"
        hidden={replacing || results.length === 0}
      >
        {results.map((result, index) => (
          <button
            type="button"
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- Each option contains a path and a highlighted text excerpt.
            role="option"
            aria-selected={index === selected}
            id={optionId(index)}
            aria-labelledby={`${optionId(index)}-path ${optionId(index)}-excerpt`}
            tabIndex={-1}
            key={optionId(index)}
            disabled={opening}
            className={`min-w-0 flex-col items-start gap-[3px] overflow-hidden ${index === selected ? "selected" : ""}`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              select(index);
              void openResult(index);
            }}
          >
            <span
              id={`${optionId(index)}-path`}
              className="flex max-w-full items-baseline gap-2 text-xs"
            >
              <strong
                className="min-w-0 truncate font-medium"
                title={result.path}
              >
                {result.path}
              </strong>
              <span className="shrink-0 text-[#acbcb2]">
                {tr(`${result.line} 行`, `Line ${result.line}`)}
              </span>
            </span>
            <code
              id={`${optionId(index)}-excerpt`}
              className="flex w-full text-left font-mono text-xs whitespace-pre"
            >
              <span className="flex max-w-1/3 shrink-0 justify-end overflow-hidden">
                {result.before}
              </span>
              <mark className="max-w-2/3 shrink-0 overflow-hidden rounded-sm bg-[#bad99d] text-ellipsis text-[#142015]">
                {result.match}
              </mark>
              <span className="min-w-0 overflow-hidden text-ellipsis">
                {result.after}
              </span>
            </code>
          </button>
        ))}
      </div>
      {error && (
        <div role="alert" className="px-4 py-2 text-xs text-[#ffd4c9]">
          {error}
        </div>
      )}
      {current?.changed ? (
        <div role="alert" className="hint">
          {tr(
            "ファイル一覧か、途中まで検索したファイルが変わりました。検索し直してください。",
            "The file list or the file being searched changed. Start a new search.",
          )}
        </div>
      ) : response && !current ? (
        <div role="alert" className="hint">
          {tr(
            "本文を検索できませんでした。作業ツリーを確認して再試行してください。",
            "Couldn't search the files. Check the worktree and try again.",
          )}
        </div>
      ) : replacing && replacementHistory && !pending && !current ? null : (
        <output className="hint block text-xs">
          {status}
          {current?.limit && (
            <span className="block">
              {current.limit === "matches"
                ? tr(
                    "続きにも一致行があります。",
                    "More matching lines are available.",
                  )
                : tr(
                    "まだ検索していないファイルがあります。",
                    "More files can be searched.",
                  )}
            </span>
          )}
          {current?.omitted ? (
            <span className="block">
              {tr(
                `${current.omitted} 件のファイルは検索できませんでした。`,
                current.omitted === 1
                  ? "1 file couldn't be searched."
                  : `${current.omitted} files couldn't be searched.`,
              )}
            </span>
          ) : null}
        </output>
      )}
      {current?.next && (
        <div className="flex justify-end border-t border-grove-line px-3 py-1.5">
          <button
            type="button"
            disabled={opening || replacementBusy}
            onClick={() => void submit(current.next)}
          >
            {tr("続きを検索", "Search next")}
          </button>
        </div>
      )}
    </section>
  );
}
