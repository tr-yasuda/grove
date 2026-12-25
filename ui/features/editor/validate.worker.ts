import { checkDocument } from "./validate.ts";

// Avoid serializing unbounded lists for malformed inputs.
const ISSUE_TRANSFER_LIMIT = 100;

self.onmessage = (e) => {
	const { path, text, version } = e.data;
	try {
		self.postMessage({
			version,
			issues: checkDocument(path, text).slice(0, ISSUE_TRANSFER_LIMIT),
		});
	} catch (e) {
		self.postMessage({
			version,
			issues: [{ line: 1, column: 1, message: String(e) }],
		});
	}
};
