import { useState, useRef, useLayoutEffect } from "react";
import { FileCode2, Folder } from "./icons.ts";
import type { Change } from "./bridge.ts";
import { tr } from "./ja.ts";
type Props = {
	editing: boolean;
	changes: Change[];
	files: string[];
	current?: string;
	dir: string;
	folder: (dir: string) => void;
	view: (edit: boolean, path: string) => void;
};
const rowHeight = 30;
const changeType: Record<string, string> = {
	A: tr("追加", "Added"),
	M: tr("変更", "Modified"),
	D: tr("削除", "Deleted"),
	R: tr("名前変更", "Renamed"),
	T: tr("種類変更", "Type changed"),
};
export function Tree({
	editing,
	changes,
	files,
	current,
	dir,
	folder,
	view,
}: Props) {
	const container = useRef<HTMLElement>(null);
	const [offset, scroll] = useState(0),
		[height, resize] = useState(600),
		[cursor, choose] = useState(0);
	const count = editing ? files.length : changes.length;
	const start = Math.max(
		0,
		Math.min(count, Math.floor(offset / rowHeight)) - 10,
	);
	const end = Math.min(count, start + Math.ceil(height / rowHeight) + 20);
	const focusRow = cursor < start || cursor >= end ? start : cursor;
	useLayoutEffect(() => {
		const el = container.current;
		if (!el) return;
		const observer = new ResizeObserver(() => resize(el.clientHeight));
		observer.observe(el);
		return () => observer.disconnect();
	}, []);
	function enter(next: string) {
		folder(next);
		// Changing the folder replaces the virtualized list.
		requestAnimationFrame(() =>
			document
				.querySelector<HTMLButtonElement>('.tree [data-testid="file"]')
				?.focus(),
		);
	}
	const up = () => enter(dir.replace(/[^/]+\/$/, ""));
	function move(index: number) {
		const el = container.current;
		if (!el || !count) return;
		const pos = Math.min(count - 1, Math.max(0, index));
		choose(pos);
		const focus = () => {
			const button = el.querySelector<HTMLButtonElement>(
				`[data-index="${pos}"]`,
			);
			if (!button) return false;
			button.focus({ preventScroll: true });
			button.scrollIntoView({ block: "nearest" });
			return true;
		};
		if (!focus()) {
			el.scrollTop = pos * rowHeight;
			scroll(el.scrollTop);
			requestAnimationFrame(focus);
		}
	}
	const rows = [];
	for (let i = start; i < end; i++) {
		const c = changes[i],
			name = editing ? files[i] : c.path;
		const full = editing ? dir + name : name;
		const directory = editing && name.endsWith("/");
		rows.push(
			<button
				type="button"
				data-testid={editing ? "file" : "change"}
				key={full}
				title={full}
				data-index={i}
				aria-current={current === full ? "true" : undefined}
				aria-label={
					directory
						? `${tr("フォルダー", "Folder")} ${full}`
						: editing
							? full
							: `${changeType[c.status] ?? c.status} ${full}`
				}
				tabIndex={i === focusRow ? 0 : -1}
				onFocus={() => choose(i)}
				className={full === current ? "selected" : ""}
				style={{ height: rowHeight }}
				onKeyDown={(e) => {
					if (e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey)
						return;
					const jump = Math.max(1, Math.floor(height / rowHeight) - 1);
					switch (e.key) {
						case "ArrowDown":
							move(i + 1);
							break;
						case "ArrowUp":
							if (i === 0 && editing && dir)
								container.current
									?.querySelector<HTMLButtonElement>(".parent")
									?.focus();
							else move(i - 1);
							break;
						case "Home":
							move(0);
							break;
						case "End":
							move(count - 1);
							break;
						case "PageUp":
							move(i - jump);
							break;
						case "PageDown":
							move(i + jump);
							break;
						case "ArrowLeft":
						case "Backspace":
							if (editing && dir) up();
							else return;
							break;
						case "ArrowRight":
							if (directory) enter(full);
							else return;
							break;
						default:
							return;
					}
					e.preventDefault();
				}}
				onClick={() => (directory ? enter(full) : view(editing, full))}
			>
				{editing ? (
					directory ? (
						<Folder />
					) : (
						<FileCode2 />
					)
				) : (
					<b className={c.status}>{c.status}</b>
				)}
				<span className="ellipsis">
					{!editing && c.status === "R" ? `${c.oldPath} → ` : ""}
					{name}
				</span>
			</button>,
		);
	}
	return (
		<section
			className="tree"
			aria-label={
				editing
					? tr("ファイル一覧", "Files")
					: tr("変更ファイル", "Changed files")
			}
			ref={container}
			onScroll={(e) => scroll(e.currentTarget.scrollTop)}
		>
			{editing && dir && (
				<button
					type="button"
					className="parent"
					title={dir}
					aria-label={tr("親フォルダーに戻る", "Go up one folder")}
					onClick={up}
					onKeyDown={(e) => {
						if (e.key === "ArrowDown") {
							e.preventDefault();
							move(0);
						}
					}}
				>
					<span className="ellipsis">‹ {dir}</span>
				</button>
			)}
			<div
				style={{
					paddingTop: start * rowHeight,
					paddingBottom: (count - end) * rowHeight,
				}}
			>
				{rows}
			</div>
		</section>
	);
}
