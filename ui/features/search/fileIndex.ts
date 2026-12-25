import { rankGroups, type Result, searchText } from "./search.ts";

// Reuse recent prefixes when backspacing or returning to a file. Cache only
// each immutable listing's best matches. Live sessions and history still rank
// on every request. A file outside the local top K cannot enter the global
// top K, since at least K other files already precede it, including stable ties.
const RECENT_FILE_QUERIES = 16;
const MAX_CACHED_QUERY_LENGTH = 256;
export function createFileIndex(paths: string[]) {
	const rows = paths.map((label) => ({ type: "File", label }));
	const listing = { rows, keys: rows.map(searchText) };
	const recent = new Map<string, Result[]>();
	return function matchFiles(query: string) {
		const cached = recent.get(query);
		if (cached) return cached;
		const matches = rankGroups([listing], query);
		if (query.length <= MAX_CACHED_QUERY_LENGTH) {
			recent.set(query, matches);
			if (recent.size > RECENT_FILE_QUERIES) {
				const oldest = recent.keys().next();
				if (!oldest.done) recent.delete(oldest.value);
			}
		}
		return matches;
	};
}
