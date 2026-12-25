import { useLayoutEffect, useRef, useState } from "react";
import type { Change } from "../../shared/bridge.ts";
import { FileCode2, Folder } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";

// Render a few rows above and below the viewport during fast scrolling.
const OVERSCAN_ROWS = 10;
const INITIAL_HEIGHT_PX = 600;

type Props = {
	editing: boolean;
	changes: Change[];
	files: string[];
	current?: string;
	dir: string;
	folder: (dir: string) => void;
	view: (edit: boolean, path: string) => void;
};
const ROW_HEIGHT_PX = 30;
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
	const [offset, setOffset] = useState(0),
		[height, setHeight] = useState(INITIAL_HEIGHT_PX),
		[cursor, setCursor] = useState(0);
	const count = editing ? files.length : changes.length;
	const start = Math.max(
		0,
		Math.min(count, Math.floor(offset / ROW_HEIGHT_PX)) - OVERSCAN_ROWS,
	);
	const end = Math.min(
		count,
		start + Math.ceil(height / ROW_HEIGHT_PX) + 2 * OVERSCAN_ROWS,
	);
	const focusRow = cursor < start || cursor >= end ? start : cursor;
	useLayoutEffect(() => {
		const el = container.current;
		if (!el) return;
		const observer = new ResizeObserver(() => setHeight(el.clientHeight));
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
		setCursor(pos);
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
			el.scrollTop = pos * ROW_HEIGHT_PX;
			setOffset(el.scrollTop);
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
				onFocus={() => setCursor(i)}
				className={full === current ? "selected" : ""}
				style={{ height: ROW_HEIGHT_PX }}
				onKeyDown={(e) => {
					if (e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey)
						return;
					const jump = Math.max(1, Math.floor(height / ROW_HEIGHT_PX) - 1);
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
			className="tree flex-1 p-[7px]"
			aria-label={
				editing
					? tr("ファイル一覧", "Files")
					: tr("変更ファイル", "Changed files")
			}
			ref={container}
			onScroll={(e) => setOffset(e.currentTarget.scrollTop)}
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
					paddingTop: start * ROW_HEIGHT_PX,
					paddingBottom: (count - end) * ROW_HEIGHT_PX,
				}}
			>
				{rows}
			</div>
		</section>
	);
}
