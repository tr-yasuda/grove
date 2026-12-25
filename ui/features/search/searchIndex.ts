import { createFileIndex } from "./fileIndex.ts";
import { type Result, rankGroups, searchText } from "./search.ts";

// Match the maximum history window returned by the event store.
const HISTORY_LIMIT = 5_000;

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
					.slice(0, HISTORY_LIMIT),
				keys: newEntries.keys
					.concat(historyEntries.keys)
					.slice(0, HISTORY_LIMIT),
			};
		}
		return {
			id,
			query,
			results: rankGroups(
				[workspaceEntries, { rows: matchFiles(query) }, historyEntries],
				query,
			),
		};
	};
}
