import { editor, MarkerSeverity } from "monaco-editor/editor/editor.api.js";
import { call } from "./bridge.ts";
import Worker from "./validate.worker.ts?worker";
import type { Issue } from "./validate.ts";

export function showIssues(model: editor.ITextModel, issues: Issue[]) {
	if (model.isDisposed()) return;
	editor.setModelMarkers(
		model,
		"grove",
		issues.slice(0, 100).map((i) => ({
			severity: MarkerSeverity.Error,
			message: i.message,
			startLineNumber: i.line,
			endLineNumber: i.line,
			startColumn: i.column,
			endColumn: i.column + 1,
		})),
	);
}
export function monitor(
	model: editor.ITextModel,
	path: string,
	id: string,
	report: (list: editor.IMarker[]) => void,
) {
	const update = () =>
		report(editor.getModelMarkers({ resource: model.uri, take: 100 }));
	const listener = editor.onDidChangeMarkers((uris) => {
		if (uris.some((uri) => uri.toString() === model.uri.toString())) update();
	});
	let timer: ReturnType<typeof setTimeout> | undefined;
	let deadline: ReturnType<typeof setTimeout> | undefined;
	let worker: Worker | undefined;
	const supported = /\.(ya?ml|toml|xml|xsd|xsl|pom|svg)$/i.test(path);
	function validate() {
		if (!supported) return;
		clearTimeout(timer);
		if (deadline !== undefined) {
			clearTimeout(deadline);
			worker?.terminate();
			worker = undefined;
			deadline = undefined;
		}
		timer = setTimeout(() => {
			worker ??= new Worker();
			const current = worker;
			const failed = () => {
				if (worker !== current) return;
				clearTimeout(deadline);
				deadline = undefined;
				current.terminate();
				worker = undefined;
				showIssues(model, [
					{ line: 1, column: 1, message: "Validation failed or timed out." },
				]);
			};
			current.onerror = failed;
			current.onmessage = (e) => {
				if (
					current !== worker ||
					model.isDisposed() ||
					e.data.version !== model.getVersionId()
				)
					return;
				clearTimeout(deadline);
				deadline = undefined;
				showIssues(model, e.data.issues);
			};
			deadline = setTimeout(failed, 5000);
			current.postMessage({
				text: model.getValue(),
				path,
				version: model.getVersionId(),
			});
		}, 250);
	}
	const change = model.onDidChangeContent(() => {
		if (/\.java$/i.test(path)) showIssues(model, []);
		validate();
	});
	validate();
	void call("indentation", id, path)
		.then((options) => {
			if (!model.isDisposed() && model.getVersionId() === 1)
				model.updateOptions(options);
		})
		.catch((e) => {
			if (!model.isDisposed())
				showIssues(model, [{ line: 1, column: 1, message: String(e) }]);
		});
	return () => {
		clearTimeout(deadline);
		clearTimeout(timer);
		change.dispose();
		listener.dispose();
		worker?.terminate();
	};
}
