import { matches, sessionQuery } from "../sessions/inbox.ts";
import { useMemo, useEffect, useEffectEvent, useRef, useState } from "react";
import { FileSlots } from "./fileSlots.ts";
import type { Session } from "../../../src/store.ts";
import { call, type Meta } from "../../shared/bridge.ts";
import { ja, tr } from "../../shared/ja.ts";
import { type Result, rank } from "./search.ts";
import { goToFile, type shortcuts } from "../settings/keyboard.ts";
import SearchWorker from "./search.worker.ts?worker";

let sharedSearchWorker: Worker | undefined,
  fileSlots = new FileSlots(),
  requestSequence = 0,
  lastHistorySeq = 0;
const emptyFiles: string[] = [];

function releaseWorker() {
  sharedSearchWorker?.terminate();
  sharedSearchWorker = undefined;
  fileSlots = new FileSlots();
  lastHistorySeq = 0;
}

export type PaletteMode = "Commands" | "Search everywhere" | typeof goToFile;

type Options = {
  sessions: Session[];
  meta?: Meta;
  worktreeFiles?: string[];
  mode: PaletteMode;
  bindings: typeof shortcuts;
  plugins?: Result[];
};
export function usePaletteSearch({
  sessions,
  meta,
  worktreeFiles,
  mode,
  plugins,
  bindings,
}: Options) {
  const everywhere = mode === "Search everywhere";
  const files = mode === "Commands" ? undefined : worktreeFiles;
  const fileListMissing = mode === goToFile && files === undefined;
  const branches = everywhere ? meta?.branches : undefined;
  const trees = everywhere ? meta?.trees : undefined;
  const availablePlugins = mode === goToFile ? undefined : plugins;
  const [selection, setSelection] = useState<{
    results: Result[];
    selectedIndex: number;
    query: string;
    files?: string[];
  }>({ results: [], selectedIndex: 0, query: "" });
  const [filterQuery, setFilterQuery] = useState("");
  const [filterId, setFilterId] = useState<string>();
  const filter = useMemo(
    () => (everywhere ? sessionQuery(filterQuery) : undefined),
    [everywhere, filterQuery],
  );
  const filteredResults = useMemo(
    () =>
      filter
        ? rank(
            sessions
              .filter((session) => matches(session, filter.filter))
              .map((session) => ({
                type: "Session",
                id: session.id,
                label: session.name,
              })),
            filter.text,
          )
        : undefined,
    [sessions, filter],
  );
  const results = filteredResults ?? (fileListMissing ? [] : selection.results);
  const selectedIndex = filter
    ? Math.max(
        0,
        results.findIndex((row) => row.id === filterId),
      )
    : selection.selectedIndex;
  // 初期選択や選択中の候補が消えたときも、次の更新より先に ID を固定する。
  if (filter && results[selectedIndex]?.id !== filterId)
    setFilterId(results[selectedIndex]?.id);
  function setSelectedIndex(index: number) {
    if (filter) setFilterId(results[index]?.id);
    else setSelection((previous) => ({ ...previous, selectedIndex: index }));
  }
  const [pending, setPending] = useState(true),
    [failure, setFailure] = useState("");
  const requestLatestSearch = useRef<() => void>(() => {}),
    searchInput = useRef<HTMLInputElement>(null);
  // Snapshot these on open or metadata refresh. Streaming session updates
  // must not continually cancel an in-flight search.
  const readPaletteContext = useEffectEvent(() => ({
    bindings,
    sessions,
  }));
  useEffect(() => {
    const { bindings, sessions } = readPaletteContext();
    // oxlint-disable-next-line react/set-state-in-effect -- Clear errors from the previous worker request before displaying new results.
    setFailure("");
    if (fileListMissing) return;
    const commandEntries: Result[] =
      mode === goToFile
        ? []
        : Object.keys(bindings).map((label) => ({
            type: "Command",
            label,
            alias: ja(label),
          }));
    for (const plugin of availablePlugins ?? []) commandEntries.push(plugin);
    const publishResults = (query: string, matches: Result[]) => {
      setSelection((previous) => {
        const active =
          previous.query === query
            ? previous.results[previous.selectedIndex]
            : undefined;
        const next = active
          ? matches.findIndex(
              (match) =>
                match.type === active.type &&
                match.seq === active.seq &&
                match.id === active.id &&
                match.label === active.label,
            )
          : -1;
        return {
          results: matches,
          selectedIndex: Math.max(0, next),
          query,
          files,
        };
      });
      setPending(false);
    };
    if (mode === "Commands") {
      // Command-only mode never fetches history or transfers file paths.
      requestLatestSearch.current = () => {
        const query = searchInput.current?.value ?? "";
        publishResults(query, rank(commandEntries, query));
      };
      requestLatestSearch.current();
      return;
    }
    setPending(true);
    sharedSearchWorker ??= new SearchWorker();
    const searchWorker = sharedSearchWorker;
    let workspaceEntries: Result[] | undefined = everywhere
      ? [
          ...sessions.map((session) => ({
            type: "Session",
            label: session.name,
            id: session.id,
          })),
          ...commandEntries,
          ...(branches ?? []).map((label) => ({ type: "Branch", label })),
          ...(trees ?? []).map((label) => ({ type: "Worktree", label })),
        ]
      : undefined;
    let historyEntries: Result[] | undefined;
    let newestHistorySeq = lastHistorySeq;
    let isSearchActive = true,
      activeRequestId = 0;
    const requestSearch = () => {
      if (!isSearchActive || activeRequestId) return;
      const query = searchInput.current?.value ?? "";
      if (everywhere && sessionQuery(query)) return;
      activeRequestId = ++requestSequence;
      try {
        searchWorker.postMessage({
          id: activeRequestId,
          query,
          filesOnly: mode === goToFile,
          workspaceEntries,
          historyEntries,
          ...fileSlots.select(files ?? emptyFiles),
        });
      } catch {
        failSearch();
        return;
      }
      if (historyEntries) lastHistorySeq = newestHistorySeq;

      workspaceEntries = undefined;
      historyEntries = undefined;
    };
    let searchTimer: number | undefined;
    function scheduleSearch() {
      if (!isSearchActive || searchTimer !== undefined || activeRequestId)
        return;
      searchTimer = window.setTimeout(() => {
        searchTimer = undefined;
        requestSearch();
      });
    }
    requestLatestSearch.current = scheduleSearch;
    searchWorker.onmessage = ({ data }) => {
      if (!isSearchActive || data.id !== activeRequestId) return;
      activeRequestId = 0;
      const queryStillCurrent = data.query === searchInput.current?.value;
      if (queryStillCurrent && !historyEntries)
        publishResults(data.query, data.results);
      // The completed request already coalesced intervening keystrokes.
      if (!queryStillCurrent || historyEntries) requestSearch();
    };
    const failSearch = () => {
      isSearchActive = false;
      releaseWorker();
      setSelection({ results: [], query: "", selectedIndex: 0 });
      requestLatestSearch.current = () => setPending(false);
      setPending(false);
      setFailure(
        tr(
          "検索に失敗しました。もう一度開いてください。",
          "Search failed. Reopen the palette to retry.",
        ),
      );
    };
    searchWorker.onerror = failSearch;
    searchWorker.onmessageerror = failSearch;
    requestSearch();
    function stopSearch() {
      isSearchActive = false;
      if (searchTimer !== undefined) window.clearTimeout(searchTimer);
      searchWorker.onmessage = null;
      searchWorker.onerror = releaseWorker;
      searchWorker.onmessageerror = releaseWorker;
    }
    if (!everywhere) return stopSearch;
    void call("history", lastHistorySeq)
      .then((historyEvents) => {
        if (!isSearchActive || !historyEvents.length) return;
        newestHistorySeq = historyEvents[0].seq;
        historyEntries = historyEvents
          .filter((historyEntry) => historyEntry.text.trim())
          .map((historyEntry) => ({
            type: "History",
            label: historyEntry.text,
            id: historyEntry.sid,
            seq: historyEntry.seq,
          }));
        requestSearch();
      })
      .catch(() => {
        if (isSearchActive)
          setFailure(
            tr(
              "会話履歴を取得できませんでした。",
              "Could not load conversation history.",
            ),
          );
      });
    return stopSearch;
  }, [
    mode,
    everywhere,
    availablePlugins,
    files,
    fileListMissing,
    branches,
    trees,
  ]);

  return {
    results,
    scrollKey: filter ? filterQuery : results,
    selectedIndex,
    setSelectedIndex,
    pending: !filter && (pending || fileListMissing),
    failure: filter ? "" : failure,
    searchInput,
    isCurrent: () =>
      filter
        ? filterQuery === searchInput.current?.value
        : !pending &&
          !fileListMissing &&
          (mode !== goToFile || selection.files === files) &&
          selection.query === searchInput.current?.value,
    queryChanged: () => {
      if (fileListMissing) return;
      const query = searchInput.current?.value ?? "";
      const filtered = everywhere && sessionQuery(query);
      setFilterQuery(filtered ? query : "");
      if (filtered) {
        setFilterId(undefined);
        return;
      }
      setPending(true);
      requestLatestSearch.current();
    },
  };
}
