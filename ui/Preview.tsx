import { tr } from "./ja.ts";
import { useEffect, useRef, useState } from "react";
import { marked } from "marked";
import DOMPurify from "dompurify";

type Query = {
	error?: string;
	tables?: { columns: string[]; rows: string[][] }[];
};
export default function Preview({ text, sql }: { text: string; sql: boolean }) {
	const content = useRef<HTMLDivElement>(null);
	const [result, show] = useState<Query>({});
	useEffect(() => {
		if (!sql) {
			if (content.current) {
				const html = marked.parse(text, { async: false });
				content.current.replaceChildren(
					DOMPurify.sanitize(html, {
						RETURN_DOM_FRAGMENT: true,
						USE_PROFILES: { html: true },
						FORBID_TAGS: [
							"dialog",
							"details",
							"select",
							"textarea",
							"img",
							"form",
							"input",
							"style",
							"audio",
							"video",
							"button",
							"iframe",
							"object",
							"embed",
							"source",
							"link",
							"meta",
						],
						FORBID_ATTR: [
							"autofocus",
							"contenteditable",
							"popover",
							"style",
							"href",
							"src",
							"id",
							"name",
							"class",
							"tabindex",
						],
					}) ?? "",
				);
			}
			return;
		}
		const w = new Worker("./workers/sql.js");
		const finish = (r: Query) => {
			show(r);
			clearTimeout(timer);
			w.terminate();
		};
		const timer = setTimeout(
			() =>
				finish({
					error: tr(
						"実行時間が5秒を超えたため停止しました。",
						"Stopped after five seconds.",
					),
				}),
			5000,
		);
		w.onmessage = (e) => finish(e.data);
		w.onerror = (e) => finish({ error: e.message });
		w.postMessage(text);
		return () => {
			w.terminate();
			clearTimeout(timer);
		};
	}, [text, sql]);
	return (
		<div className="document-preview" ref={content}>
			{sql && (
				<>
					<small>
						{tr(
							"一時 SQLite ・ 実行ごとに初期化",
							"In-memory SQLite · reset on each run",
						)}
					</small>
					<pre>
						{result.error ??
							(result.tables
								? result.tables.length
									? ""
									: tr("実行完了", "Done")
								: tr("実行中…", "Running…"))}
					</pre>
					{result.tables?.map((t, i) => (
						<table key={JSON.stringify([i, t.columns])}>
							<thead>
								<tr>
									{t.columns.map((c, j) => (
										<th key={JSON.stringify([c, j])}>{c}</th>
									))}
								</tr>
							</thead>
							<tbody>
								{t.rows.map((r, j) => (
									<tr key={JSON.stringify([r, j])}>
										{r.map((c, k) => (
											<td key={JSON.stringify([c, k])}>{c}</td>
										))}
									</tr>
								))}
							</tbody>
						</table>
					))}
				</>
			)}
		</div>
	);
}
