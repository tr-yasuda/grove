import { tr } from "./ja.ts";
import { useState, lazy, Suspense } from "react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { call } from "./bridge.ts";
import { showIssues } from "./editorTools.ts";
import { Problem, Format, Preview, Run } from "./icons.ts";
const DocumentPreview = lazy(() => import("./Preview.tsx"));
export function useInspection(
	path: string,
	pane: React.RefObject<editor.IStandaloneCodeEditor | null>,
) {
	const [issues, report] = useState<editor.IMarker[]>([]);
	const [visible, toggle] = useState(false);
	const [preview, show] = useState<string>();
	const [waiting, set] = useState(false);
	const sql = /\.sql$/i.test(path);
	const toolbar = (
		<>
			{(/\.(md|markdown)$/i.test(path) || sql) && (
				<button
					type="button"
					onClick={() =>
						show(preview === undefined ? pane.current?.getValue() : undefined)
					}
				>
					<Preview />
					{preview !== undefined
						? tr("閉じる", "Close")
						: sql
							? tr("一時DBで実行", "Run in memory")
							: tr("プレビュー", "Preview")}
				</button>
			)}
			{/\.java$/i.test(path) && (
				<button
					type="button"
					disabled={waiting}
					onClick={async () => {
						const model = pane.current?.getModel();
						if (!model) return;
						const v = model.getVersionId();
						set(true);
						try {
							const result = await call("diagnose", model.getValue());
							if (!model.isDisposed() && model.getVersionId() === v) {
								showIssues(model, result);
								toggle(true);
							}
						} finally {
							set(false);
						}
					}}
				>
					<Run />
					{waiting
						? tr("検査中…", "Checking…")
						: tr("構文検査", "Check syntax")}
				</button>
			)}
			{/\.(ts|js|mjs|cjs|mts|cts|html?|css|less|scss|json)$/i.test(path) && (
				<button
					type="button"
					title={tr("ドキュメントの整形", "Format document")}
					onClick={() =>
						void pane.current?.getAction("editor.action.formatDocument")?.run()
					}
				>
					<Format />
					{tr("整形", "Format")}
				</button>
			)}
			<button
				type="button"
				data-testid="issues"
				onClick={() => toggle(!visible)}
			>
				<Problem />
				{tr("問題", "Problems")} {issues.length}
			</button>
		</>
	);
	const panel = (
		<>
			{visible && (
				<div className="issues">
					{issues.length === 0
						? tr("現在の診断結果はありません", "No diagnostics")
						: issues.map((i) => (
								<button
									type="button"
									key={JSON.stringify([
										i.startLineNumber,
										i.startColumn,
										i.message,
										i.owner,
										i.code,
									])}
									onClick={() => {
										pane.current?.revealLineInCenter(i.startLineNumber);
										pane.current?.setPosition({
											lineNumber: i.startLineNumber,
											column: i.startColumn,
										});
										pane.current?.focus();
									}}
								>
									<small>
										{i.startLineNumber}:{i.startColumn}
									</small>
									{i.message}
								</button>
							))}
				</div>
			)}
			{preview !== undefined && (
				<Suspense>
					<DocumentPreview text={preview} sql={sql} />
				</Suspense>
			)}
		</>
	);
	return { toolbar, panel, report, closePreview: () => show(undefined) };
}
