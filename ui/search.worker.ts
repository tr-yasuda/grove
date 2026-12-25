import { rankGroups, searchText, type Result } from "./search.ts";
function index(rows: Result[] = []) {
	return { rows, keys: rows.map(searchText) };
}
let files = index(),
	history = index(),
	head = index();
type Request = {
	id: number;
	q: string;
	files?: string[];
	head?: Result[];
	history?: Result[];
};
self.onmessage = ({ data }: MessageEvent<Request>) => {
	const { id, q } = data;
	if (data.head) head = index(data.head);
	if (data.files)
		files = index(data.files.map((label) => ({ type: "File", label })));
	if (data.history?.length) {
		const fresh = index(data.history);
		history = {
			rows: fresh.rows.concat(history.rows).slice(0, 5000),
			keys: fresh.keys.concat(history.keys).slice(0, 5000),
		};
	}
	self.postMessage({ id, q, items: rankGroups([head, files, history], q) });
};
