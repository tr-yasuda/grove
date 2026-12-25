import { type Result, rankGroups, searchText } from "./search.ts";

// Match the maximum history window returned by the event store.
const HISTORY_LIMIT = 5_000;

function indexResults(rows: Result[] = []) {
	return { rows, keys: rows.map(searchText) };
}
const fileIndexes = new Map<number, ReturnType<typeof indexResults>>();
let historyEntries = indexResults(),
	workspaceEntries = indexResults();
type Request = {
	id: number;
	query: string;
	slot: number;
	files?: string[];
	workspaceEntries?: Result[];
	historyEntries?: Result[];
};
self.onmessage = ({ data }: MessageEvent<Request>) => {
	const { id, query } = data;
	if (data.workspaceEntries)
		workspaceEntries = indexResults(data.workspaceEntries);
	if (data.files)
		fileIndexes.set(
			data.slot,
			indexResults(data.files.map((label) => ({ type: "File", label }))),
		);
	const files = fileIndexes.get(data.slot);
	if (!files) throw Error("Missing file search index");
	if (data.historyEntries?.length) {
		const newEntries = indexResults(data.historyEntries);
		historyEntries = {
			rows: newEntries.rows.concat(historyEntries.rows).slice(0, HISTORY_LIMIT),
			keys: newEntries.keys.concat(historyEntries.keys).slice(0, HISTORY_LIMIT),
		};
	}
	self.postMessage({
		id,
		query,
		results: rankGroups([workspaceEntries, files, historyEntries], query),
	});
};
