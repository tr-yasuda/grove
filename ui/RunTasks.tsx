import { tr } from "./ja.ts";
import { useEffect, useState } from "react";
import type { Job } from "../src/tools.ts";
import { call } from "./bridge.ts";
import { Run } from "./icons.ts";

export function RunTasks({
	id,
	busy,
	done,
}: {
	id: string;
	busy: boolean;
	done: () => void;
}) {
	const [jobs, set] = useState<Job[]>(),
		[chosen, select] = useState<Job>(),
		[error, fail] = useState("");
	useEffect(() => {
		void call("jobs", id)
			.then(set)
			.catch((e) => fail(String(e)));
	}, [id]);
	return (
		<section className="dialog run-tasks">
			<h3>{tr("ビルド・テスト", "Build and test")}</h3>
			{error && <pre role="alert">{error}</pre>}
			{!error && !jobs && tr("実行可能なタスクを検索中…", "Looking for tasks…")}
			{jobs?.length === 0 &&
				tr(
					"この作業ツリーのルートには対応する設定がありません。",
					"No supported build files at the worktree root.",
				)}
			{jobs?.map((j) => (
				<button
					type="button"
					className={chosen === j ? "selected" : ""}
					key={j.key}
					onClick={() => select(j)}
				>
					<small>{j.group}</small>
					<code>{j.command}</code>
				</button>
			))}
			{chosen && (
				<div className="task-confirm">
					<pre>
						{chosen.command}
						{chosen.script ? `\n${chosen.script}` : ""}
					</pre>
					<p>
						{tr(
							"作業ツリー内でローカルユーザーの権限で実行します。フックやビルド定義を含め、信頼できるプロジェクトでのみ実行してください。",
							"Runs locally with your user permissions. Only run trusted build files and hooks.",
						)}
					</p>
					<button
						className="primary"
						type="button"
						disabled={busy}
						onClick={async () => {
							try {
								await call("run", id, "", [], chosen.key);
								done();
							} catch (e) {
								fail(String(e));
							}
						}}
					>
						<Run />
						{busy
							? tr("現在は実行できません", "Not available")
							: tr("実行する", "Run")}
					</button>
				</div>
			)}
		</section>
	);
}
