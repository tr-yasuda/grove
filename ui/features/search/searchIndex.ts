import { rankSnapshot } from "./rankedSnapshot.ts";
import { createFileIndex } from "./fileIndex.ts";
import { type Result, rankGroups, searchText } from "./search.ts";

// The SQLite and renderer windows are checked together in test/search.test.ts.
const SEARCH_HISTORY_LIMIT = 10_000;

function indexResults(rows: Result[] = []) {
  return { rows, keys: rows.map(searchText) };
}
export type SearchRequest = {
  id: number;
  query: string;
  slot: number;
  files?: string[];
  workspaceEntries?: Result[];
  historyEntries?: Result[];
};
export function createSearchIndex() {
  const fileIndexes = new Map<number, ReturnType<typeof createFileIndex>>();
  let historyEntries = indexResults(),
    workspaceEntries = indexResults();
  let matchHistory = rankSnapshot(historyEntries);
  return function search(data: SearchRequest) {
    const { id, query } = data;
    if (data.workspaceEntries)
      workspaceEntries = indexResults(data.workspaceEntries);
    if (data.files) fileIndexes.set(data.slot, createFileIndex(data.files));
    const matchFiles = fileIndexes.get(data.slot);
    if (!matchFiles) throw Error("Missing file search index");
    if (data.historyEntries?.length) {
      const newEntries = indexResults(data.historyEntries);
      historyEntries = {
        rows: newEntries.rows
          .concat(historyEntries.rows)
          .slice(0, SEARCH_HISTORY_LIMIT),
        keys: newEntries.keys
          .concat(historyEntries.keys)
          .slice(0, SEARCH_HISTORY_LIMIT),
      };
      matchHistory = rankSnapshot(historyEntries);
    }
    return {
      id,
      query,
      results: rankGroups(
        [
          workspaceEntries,
          { rows: matchFiles(query) },
          { rows: matchHistory(query) },
        ],
        query,
      ),
    };
  };
}
