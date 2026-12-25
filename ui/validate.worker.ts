import { checkDocument } from "./validate.ts";
self.onmessage = (e) => {
	const { path, text, version } = e.data;
	try {
		self.postMessage({
			version,
			issues: checkDocument(path, text).slice(0, 100),
		});
	} catch (e) {
		self.postMessage({
			version,
			issues: [{ line: 1, column: 1, message: String(e) }],
		});
	}
};
