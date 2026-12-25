import { ja, tr } from "./ja.ts";
import { useState, useEffect, useRef } from "react";
import { Search, CornerDownLeft } from "./icons.ts";
import { call, type Meta } from "./bridge.ts";
import type { Session } from "../src/store.ts";
import { rank, type Result } from "./search.ts";
import SearchWorker from "./search.worker.ts?worker";

export const shortcuts = {
	"Run tasks": "Ctrl+Shift+F10",
	"Search everywhere": "Ctrl+K",
	Commands: "Ctrl+Shift+P",
	"New session": "Ctrl+Alt+N",
	"Refresh changes": "Ctrl+Alt+R",
	"Toggle terminal": "Ctrl+`",
	Files: "Ctrl+Alt+F",
	Review: "Ctrl+Alt+D",
	"Focus prompt": "Ctrl+Enter",
	"Key bindings": "Ctrl+Alt+K",
};
export type Action = keyof typeof shortcuts;
export function chord(e: KeyboardEvent) {
	return [
		e.metaKey || e.ctrlKey ? "Ctrl" : "",
		e.altKey ? "Alt" : "",
		e.shiftKey ? "Shift" : "",
		e.key.length === 1 ? e.key.toUpperCase() : e.key,
	]
		.filter(Boolean)
		.join("+");
}
let sharedWorker: Worker | undefined,
	indexed: string[] | undefined,
	serial = 0,
	lastHistory = 0;
const emptyFiles: string[] = [];
export function Palette({
	sessions,
	meta,
	select,
	commands,
	bindings,
}: {
	sessions: Session[];
	meta?: Meta;
	select: (r: Result) => void;
	commands: boolean;
	bindings: typeof shortcuts;
}) {
	const [items, set] = useState<Result[]>([]),
		[index, focus] = useState(0);
	const [pending, working] = useState(true),
		[failure, fail] = useState("");
	const latest = useRef(""),
		request = useRef<() => void>(() => {}),
		input = useRef<HTMLInputElement>(null);
	const title = ja(commands ? "Commands" : "Search everywhere");
	// biome-ignore lint/correctness/useExhaustiveDependencies: capture stable sessions and shortcuts at open, refresh when metadata is ready.
	useEffect(() => {
		const actions: Result[] = Object.keys(bindings).map((label) => ({
			type: "Command",
			label,
			alias: ja(label),
		}));
		const publish = (q: string, items: Result[]) => {
			const same = latest.current === q;
			latest.current = q;
			set(items);
			working(false);
			focus((previous) => (same && previous < items.length ? previous : 0));
		};
		if (commands) {
			// Command-only mode never fetches history or transfers file paths.
			request.current = () => {
				const query = input.current?.value ?? "";
				publish(query, rank(actions, query));
			};
			request.current();
			return;
		}
		sharedWorker ??= new SearchWorker();
		const worker = sharedWorker;
		let head: Result[] | undefined = [
			...sessions.map((s) => ({ type: "Session", label: s.name, id: s.id })),
			...actions,
			...(meta?.branches ?? []).map((label) => ({ type: "Branch", label })),
			...(meta?.trees ?? []).map((label) => ({ type: "Worktree", label })),
		];
		let history: Result[] | undefined;
		let through = lastHistory;
		let active = true,
			inFlight = 0;
		const run = () => {
			if (!active || inFlight) return;
			const q = input.current?.value ?? "";
			inFlight = ++serial;
			const files = meta?.files ?? emptyFiles;
			worker.postMessage({
				id: inFlight,
				q,
				head,
				history,
				files: files === indexed ? undefined : files,
			});
			if (history) lastHistory = through;
			indexed = files;
			head = undefined;
			history = undefined;
		};
		request.current = run;
		worker.onmessage = ({ data }) => {
			if (!active || data.id !== inFlight) return;
			inFlight = 0;
			const current = data.q === input.current?.value;
			if (current) publish(data.q, data.items);
			if (!current || history) run();
		};
		worker.onerror = () => {
			active = false;
			worker.terminate();
			sharedWorker = undefined;
			indexed = undefined;
			lastHistory = 0;
			working(false);
			fail(
				tr(
					"検索に失敗しました。もう一度開いてください。",
					"Search failed. Reopen the palette to retry.",
				),
			);
		};
		run();
		void call("history", lastHistory)
			.then((log) => {
				if (!active || !log.length) return;
				through = log[0].seq;
				history = log
					.filter((e) => e.text.trim())
					.map((e) => ({
						type: "History",
						label: e.text,
						id: e.sid,
						seq: e.seq,
					}));
				run();
			})
			.catch(() => {
				if (active)
					fail(
						tr(
							"会話履歴を取得できませんでした。",
							"Could not load conversation history.",
						),
					);
			});
		return () => {
			active = false;
			worker.onmessage = null;
			worker.onerror = null;
		};
	}, [commands, meta?.files, meta?.branches, meta?.trees]);
	useEffect(() => {
		document
			.getElementById(`result-${index}`)
			?.scrollIntoView({ block: "nearest" });
	}, [index]);
	return (
		<section className="palette" aria-label={title}>
			<div className="bar">
				<Search aria-hidden="true" />
				<input
					role="combobox"
					aria-expanded="true"
					aria-autocomplete="list"
					aria-label={title}
					aria-controls="grove-results"
					aria-activedescendant={items[index] ? `result-${index}` : undefined}
					autoComplete="off"
					spellCheck={false}
					autoFocus
					data-testid="search"
					ref={input}
					placeholder={
						commands
							? tr("コマンドを検索", "Find a command")
							: tr(
									"セッション、ファイル、履歴、ブランチを検索…",
									"Search sessions, files, history, branches…",
								)
					}
					onChange={() => {
						working(true);
						request.current();
					}}
					onKeyDown={(e) => {
						if (e.nativeEvent.isComposing) return;
						if (
							e.key === "Enter" &&
							!pending &&
							latest.current === e.currentTarget.value &&
							items[index]
						) {
							e.preventDefault();
							select(items[index]);
							return;
						}
						if (!items.length) return;
						const last = items.length - 1;
						const movement: Record<string, number> = {
							ArrowDown: index === last ? 0 : index + 1,
							ArrowUp: index === 0 ? last : index - 1,
							PageDown: Math.min(last, index + 8),
							PageUp: Math.max(0, index - 8),
						};
						if (e.ctrlKey || e.metaKey) {
							movement.Home = 0;
							movement.End = last;
						}
						const next = movement[e.key];
						if (typeof next === "number") {
							e.preventDefault();
							focus(next);
						}
					}}
				/>
			</div>
			<div
				className="results"
				id="grove-results"
				role="listbox"
				aria-label={tr("検索結果", "Results")}
				aria-busy={pending}
			>
				{items.map((r, i) => (
					<button
						type="button"
						role="option"
						aria-selected={i === index}
						tabIndex={-1}
						key={r.type + (r.seq ?? r.id ?? r.label)}
						id={`result-${i}`}
						className={i === index ? "selected" : ""}
						onMouseDown={(e) => e.preventDefault()}
						onClick={() => {
							if (!pending) select(r);
						}}
						title={r.alias ?? r.label}
					>
						<small>{ja(r.type)}</small>
						<span className="ellipsis">{r.alias ?? r.label}</span>
						{r.type === "History" && (
							<small
								className="ellipsis"
								style={{ marginLeft: "auto", maxWidth: "30%" }}
							>
								{sessions.find((s) => s.id === r.id)?.name}
							</small>
						)}
						{r.type === "Command" && <kbd>{bindings[r.label as Action]}</kbd>}
						{i === index && <CornerDownLeft aria-hidden="true" />}
					</button>
				))}
			</div>
			{failure && (
				<div className="hint" role="alert">
					{failure}
				</div>
			)}
			{!items.length && !failure && (
				<div className="hint" role="status">
					{pending
						? tr("検索中…", "Searching…")
						: tr("一致する項目がありません", "No matches")}
				</div>
			)}
		</section>
	);
}
