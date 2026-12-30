import { rankSnapshot } from "./rankedSnapshot.ts";
import { createFileIndex } from "./fileIndex.ts";
import { FILE_INDEX_SLOTS } from "./fileSlots.ts";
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
  filesOnly?: boolean;
  workspaceEntries?: Result[];
  historyEntries?: Result[];
};
export function createSearchIndex() {
  const fileIndexes: {
    slot: number;
    match?: ReturnType<typeof createFileIndex>;
  }[] = Array.from({ length: FILE_INDEX_SLOTS }, (_, slot) => ({ slot }));
  let historyEntries = indexResults(),
    workspaceEntries = indexResults();
  let matchHistory = rankSnapshot(historyEntries);
  return function search(data: SearchRequest) {
    const { id, query } = data;
    const fileIndex = fileIndexes.find((index) => index.slot === data.slot);
    if (!fileIndex) throw Error("Invalid file search slot");
    if (data.workspaceEntries)
      workspaceEntries = indexResults(data.workspaceEntries);
    if (data.files) fileIndex.match = createFileIndex(data.files);
    if (!fileIndex.match) throw Error("Missing file search index");
    if (data.filesOnly)
      return { id, query, results: fileIndex.match(query, true) };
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
          { rows: fileIndex.match(query) },
          { rows: matchHistory(query) },
        ],
        query,
      ),
    };
  };
}
