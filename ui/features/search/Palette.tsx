import { useEffect, useRef, useState } from "react";
import type { Session } from "../../../src/store.ts";
import { call, type Meta } from "../../shared/bridge.ts";
import { CornerDownLeft, Search } from "../../shared/icons.ts";
import { ja, tr } from "../../shared/ja.ts";
import { type Result, rank } from "./search.ts";
import SearchWorker from "./search.worker.ts?worker";

const PAGE_STEP = 8;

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
export function chord(keyEvent: KeyboardEvent) {
	return [
		keyEvent.metaKey || keyEvent.ctrlKey ? "Ctrl" : "",
		keyEvent.altKey ? "Alt" : "",
		keyEvent.shiftKey ? "Shift" : "",
		keyEvent.key.length === 1 ? keyEvent.key.toUpperCase() : keyEvent.key,
	]
		.filter(Boolean)
		.join("+");
}
let sharedSearchWorker: Worker | undefined,
	indexedFiles: string[] | undefined,
	requestSequence = 0,
	lastHistorySeq = 0;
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
	select: (result: Result) => void;
	commands: boolean;
	bindings: typeof shortcuts;
}) {
	const [results, setResults] = useState<Result[]>([]),
		[selectedIndex, setSelectedIndex] = useState(0);
	const [pending, setPending] = useState(true),
		[failure, setFailure] = useState("");
	const displayedQuery = useRef(""),
		requestLatestSearch = useRef<() => void>(() => {}),
		searchInput = useRef<HTMLInputElement>(null);
	const title = ja(commands ? "Commands" : "Search everywhere");
	// biome-ignore lint/correctness/useExhaustiveDependencies: capture stable sessions and shortcuts at open, refresh when metadata is ready.
	useEffect(() => {
		const commandEntries: Result[] = Object.keys(bindings).map((label) => ({
			type: "Command",
			label,
			alias: ja(label),
		}));
		const publishResults = (query: string, matches: Result[]) => {
			const sameQuery = displayedQuery.current === query;
			displayedQuery.current = query;
			setResults(matches);
			setPending(false);
			setSelectedIndex((previous) =>
				sameQuery && previous < matches.length ? previous : 0,
			);
		};
		if (commands) {
			// Command-only mode never fetches history or transfers file paths.
			requestLatestSearch.current = () => {
				const query = searchInput.current?.value ?? "";
				publishResults(query, rank(commandEntries, query));
			};
			requestLatestSearch.current();
			return;
		}
		sharedSearchWorker ??= new SearchWorker();
		const searchWorker = sharedSearchWorker;
		let workspaceEntries: Result[] | undefined = [
			...sessions.map((session) => ({
				type: "Session",
				label: session.name,
				id: session.id,
			})),
			...commandEntries,
			...(meta?.branches ?? []).map((label) => ({ type: "Branch", label })),
			...(meta?.trees ?? []).map((label) => ({ type: "Worktree", label })),
		];
		let historyEntries: Result[] | undefined;
		let newestHistorySeq = lastHistorySeq;
		let isSearchActive = true,
			activeRequestId = 0;
		const requestSearch = () => {
			if (!isSearchActive || activeRequestId) return;
			const query = searchInput.current?.value ?? "";
			activeRequestId = ++requestSequence;
			const files = meta?.files ?? emptyFiles;
			searchWorker.postMessage({
				id: activeRequestId,
				query,
				workspaceEntries,
				historyEntries,
				files: files === indexedFiles ? undefined : files,
			});
			if (historyEntries) lastHistorySeq = newestHistorySeq;
			indexedFiles = files;
			workspaceEntries = undefined;
			historyEntries = undefined;
		};
		requestLatestSearch.current = requestSearch;
		searchWorker.onmessage = ({ data }) => {
			if (!isSearchActive || data.id !== activeRequestId) return;
			activeRequestId = 0;
			const queryStillCurrent = data.query === searchInput.current?.value;
			if (queryStillCurrent) publishResults(data.query, data.results);
			if (!queryStillCurrent || historyEntries) requestSearch();
		};
		searchWorker.onerror = () => {
			isSearchActive = false;
			searchWorker.terminate();
			sharedSearchWorker = undefined;
			indexedFiles = undefined;
			lastHistorySeq = 0;
			setPending(false);
			setFailure(
				tr(
					"検索に失敗しました。もう一度開いてください。",
					"Search failed. Reopen the palette to retry.",
				),
			);
		};
		requestSearch();
		void call("history", lastHistorySeq)
			.then((historyEvents) => {
				if (!isSearchActive || !historyEvents.length) return;
				newestHistorySeq = historyEvents[0].seq;
				historyEntries = historyEvents
					.filter((historyEntry) => historyEntry.text.trim())
					.map((historyEntry) => ({
						type: "History",
						label: historyEntry.text,
						id: historyEntry.sid,
						seq: historyEntry.seq,
					}));
				requestSearch();
			})
			.catch(() => {
				if (isSearchActive)
					setFailure(
						tr(
							"会話履歴を取得できませんでした。",
							"Could not load conversation history.",
						),
					);
			});
		return () => {
			isSearchActive = false;
			searchWorker.onmessage = null;
			searchWorker.onerror = null;
		};
	}, [commands, meta?.files, meta?.branches, meta?.trees]);
	useEffect(() => {
		document
			.getElementById(`result-${selectedIndex}`)
			?.scrollIntoView({ block: "nearest" });
	}, [selectedIndex]);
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
					aria-activedescendant={
						results[selectedIndex] ? `result-${selectedIndex}` : undefined
					}
					autoComplete="off"
					spellCheck={false}
					autoFocus
					data-testid="search"
					ref={searchInput}
					placeholder={
						commands
							? tr("コマンドを検索", "Find a command")
							: tr(
									"セッション、ファイル、履歴、ブランチを検索…",
									"Search sessions, files, history, branches…",
								)
					}
					onChange={() => {
						setPending(true);
						requestLatestSearch.current();
					}}
					onKeyDown={(keyEvent) => {
						if (keyEvent.nativeEvent.isComposing) return;
						if (
							keyEvent.key === "Enter" &&
							!pending &&
							displayedQuery.current === keyEvent.currentTarget.value &&
							results[selectedIndex]
						) {
							keyEvent.preventDefault();
							select(results[selectedIndex]);
							return;
						}
						if (!results.length) return;
						const lastIndex = results.length - 1;
						const indexByKey: Record<string, number> = {
							ArrowDown: selectedIndex === lastIndex ? 0 : selectedIndex + 1,
							ArrowUp: selectedIndex === 0 ? lastIndex : selectedIndex - 1,
							PageDown: Math.min(lastIndex, selectedIndex + PAGE_STEP),
							PageUp: Math.max(0, selectedIndex - PAGE_STEP),
						};
						if (keyEvent.ctrlKey || keyEvent.metaKey) {
							indexByKey.Home = 0;
							indexByKey.End = lastIndex;
						}
						const nextIndex = indexByKey[keyEvent.key];
						if (typeof nextIndex === "number") {
							keyEvent.preventDefault();
							setSelectedIndex(nextIndex);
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
				{results.map((result, resultIndex) => (
					<button
						type="button"
						role="option"
						aria-selected={resultIndex === selectedIndex}
						tabIndex={-1}
						key={result.type + (result.seq ?? result.id ?? result.label)}
						id={`result-${resultIndex}`}
						className={resultIndex === selectedIndex ? "selected" : ""}
						onMouseDown={(mouseEvent) => mouseEvent.preventDefault()}
						onClick={() => {
							if (!pending) select(result);
						}}
						title={result.alias ?? result.label}
					>
						<small>{ja(result.type)}</small>
						<span className="ellipsis">{result.alias ?? result.label}</span>
						{result.type === "History" && (
							<small
								className="ellipsis"
								style={{ marginLeft: "auto", maxWidth: "30%" }}
							>
								{sessions.find((session) => session.id === result.id)?.name}
							</small>
						)}
						{result.type === "Command" && (
							<kbd>{bindings[result.label as Action]}</kbd>
						)}
						{resultIndex === selectedIndex && (
							<CornerDownLeft aria-hidden="true" />
						)}
					</button>
				))}
			</div>
			{failure && (
				<div className="hint" role="alert">
					{failure}
				</div>
			)}
			{!results.length && !failure && (
				<div className="hint" role="status">
					{pending
						? tr("検索中…", "Searching…")
						: tr("一致する項目がありません", "No matches")}
				</div>
			)}
		</section>
	);
}
