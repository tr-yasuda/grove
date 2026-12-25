import { Views } from "./switching.ts";
import { RunTasks } from "./RunTasks.tsx";
import { Run } from "./icons.ts";
import "./features.css";
import { Modal } from "./Modal.tsx";
import { ja, english, tr } from "./ja.ts";
import { createRoot } from "react-dom/client";
import {
	useState,
	useEffect,
	useEffectEvent,
	useMemo,
	useRef,
	lazy,
	Suspense,
} from "react";
import {
	PanelsTopLeft,
	FolderOpen,
	GitBranch,
	GitCommitHorizontal,
	TerminalSquare,
	Plus,
	Search,
	Settings2,
	RefreshCw,
	Columns2,
	Rows2,
	FileCode2,
	ChevronRight,
	Archive,
	Pencil,
	SquareStack,
	Check,
	Command,
} from "./icons.ts";
import { Palette, chord, shortcuts, type Action } from "./Palette.tsx";
import { call, type Meta, type Change } from "./bridge.ts";
import { usePref, Grip, short, clock } from "./common.tsx";
import { Activity, type Detail } from "./Activity.tsx";
import type { Session } from "../src/store.ts";
import type { Result } from "./search.ts";
import "./style.css";
import { Tree } from "./Tree.tsx";

document.documentElement.lang = english ? "en" : "ja";
const Code = lazy(async () => {
	if (!english) await import("monaco-editor/nls/lang/ja.js");
	return { default: (await import("./Code.tsx")).Code };
});
const Shell = lazy(() => import("./Terminal.tsx"));
const empty = { events: [], notes: [], points: [], asks: [] };
function App() {
	const [sessions, list] = useState<Session[]>([]),
		[id, choose] = usePref("current", "");
	const s = sessions.find((r) => r.id === id);
	const [modal, show] = useState(""),
		[error, fail] = useState(""),
		[repo, path] = useState(""),
		[name, title] = useState(""),
		[busy, lock] = useState(false);
	const [savedBindings, bind] = usePref("bindings", shortcuts),
		[archive, hide] = usePref("archive", false);
	const bindings = useMemo(
		() => ({ ...shortcuts, ...savedBindings }),
		[savedBindings],
	);
	const [left, width] = usePref("left", 234),
		[middle, size] = usePref("middle", 375),
		[bottom, height] = usePref("bottom", 225);
	const [terminal, toggle] = usePref("terminal", false),
		[split, divide] = usePref("split", true);
	const [opened, remember] = useState<string[]>([]);
	useEffect(() => {
		if (terminal && s?.id)
			remember((old) => (old.includes(s.id) ? old : [...old, s.id]));
	}, [terminal, s?.id]);
	const [detail, update] = useState<Detail>(empty),
		[until, page] = useState<number>(),
		[meta, index] = useState<Meta>();
	const [tip, setTip] = useState<{
		hash: string;
		subject: string;
		name: string;
	}>();
	const [old, from] = useState(""),
		[target, to] = useState(""),
		[changes, change] = useState<Change[]>([]);
	const [editing, edit] = usePref("editing", false),
		[file, select] = usePref("selected", ""),
		[dir, folder] = useState("");
	const [data, load] = useState<{
			key: string;
			before?: string;
			after: string;
		}>(),
		[warning, warn] = useState("");
	const [version, refresh] = useState(0),
		[tick, signal] = useState(0);
	const [views] = useState(() => new Views());
	const [anchor, jump] = useState<{
		side: "old" | "new";
		start: number;
		end: number;
		path: string;
		target: string;
	}>();
	const [updating, revalidating] = useState(false);
	const dirty = useRef(false);
	function safe() {
		return (
			!dirty.current ||
			confirm(
				tr(
					"未保存の変更があります。このファイルを離れますか？",
					"Leave this file with unsaved changes?",
				),
			)
		);
	}
	function navigate(next: string, seq?: number) {
		if (next !== id && !safe()) return;
		if (next !== id) {
			dirty.current = false;
			if (meta && !old && !target)
				views.remember(id, {
					meta,
					file,
					editing,
					dir,
					changes,
					preview: data,
				});
			const saved = views.take(next);
			load(saved?.preview);
			choose(next);
			setTip(undefined);
			index(saved?.meta);
			from("");
			to("");
			folder(saved?.dir ?? "");
			edit(saved?.editing ?? false);
			select(saved?.file ?? "");
			jump(undefined);
			update(empty);
			change(saved?.changes ?? []);
		}
		hide(!!sessions.find((r) => r.id === next)?.archived);
		page(seq);
		show("");
	}
	useEffect(() => {
		const rejection = (e: PromiseRejectionEvent) => fail(String(e.reason));
		window.addEventListener("unhandledrejection", rejection);
		let timer: ReturnType<typeof setTimeout> | undefined;
		const off = window.grove.on((_, data) => {
			if (data === undefined)
				timer ??= setTimeout(() => {
					timer = undefined;
					signal((n) => n + 1);
				}, 85);
		});
		window.onbeforeunload = (e) => {
			if (dirty.current) e.preventDefault();
		};
		return () => {
			off();
			clearTimeout(timer);
			window.removeEventListener("unhandledrejection", rejection);
		};
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: tick is a coalesced IPC invalidation token.
	useEffect(() => {
		let live = true;
		void call("list").then((rows) => {
			if (live) {
				list(rows);
				if (!rows.length) show("New session");
				else if (!rows.some((r) => r.id === id)) choose(rows[0].id);
			}
		});
		if (id)
			void call("detail", id, until).then((d) => {
				if (live) update(d);
			});
		return () => {
			live = false;
		};
	}, [tick, id, until, choose]);
	const lastTurn = detail.points.find((p) => p.label === "After")?.time;
	const active = s?.state === "running" || s?.state === "waiting";
	const known = !!s,
		paused = active && !!meta;
	// biome-ignore lint/correctness/useExhaustiveDependencies: version and checkpoint timestamp explicitly invalidate the Git cache.
	useEffect(() => {
		if (!known || paused) {
			revalidating(false);
			return;
		}
		let live = true;
		revalidating(true);
		void call("inspect", id)
			.then((m) => {
				if (live) {
					index((prev) =>
						prev &&
						prev.files.length === m.files.length &&
						prev.files.every((f, i) => m.files[i] === f)
							? { ...m, files: prev.files }
							: m,
					);
					signal((n) => n + 1);
				}
			})
			.catch((e) => {
				if (live) {
					index(undefined);
					change([]);
					fail(String(e));
				}
			})
			.finally(() => {
				if (live) revalidating(false);
			});
		return () => {
			live = false;
		};
	}, [known, id, paused, active, version, lastTurn]);
	const base = old || s?.base || "",
		rev = target || meta?.rev || "";
	useEffect(() => {
		let live = true;
		if (base && rev)
			void call("changes", id, base, rev)
				.then((c) => {
					if (live) change(c);
				})
				.catch((e) => {
					if (live) {
						change([]);
						fail(String(e));
					}
				});
		return () => {
			live = false;
		};
	}, [base, rev, id]);
	const match = changes.find((c) => c.path === file) ?? changes[0];
	const current = editing ? file : match?.path,
		previous = editing ? "" : match?.oldPath;
	const isImage = editing && /\.(png|jpe?g|gif|webp|ico)$/i.test(current || "");
	const compiled = editing && /\.class$/i.test(current || "");
	const key = JSON.stringify([
		id,
		current,
		previous,
		editing ? null : [base, rev],
	]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: key includes revisions for diff only, preserving dirty editor buffers.
	useEffect(() => {
		let live = true;
		warn("");
		if (current && !editing && data?.key === key) return;
		if (current) {
			const read = isImage
				? call("image", id, current).then((after) => ({ after }))
				: compiled
					? call("bytecode", id, current).then((after) => ({ after }))
					: editing
						? call("read", id, current).then((after) => ({ after }))
						: call("diff", id, base, rev, current, previous ?? current);
			void read
				.then((d) => {
					if (live) load({ ...d, key });
				})
				.catch((e) => {
					if (live) warn(String(e));
				});
		}
		return () => {
			live = false;
		};
	}, [key]);
	function view(isFile: boolean, p = "") {
		if (editing === isFile && p === file) {
			show("");
			return;
		}
		if (!safe()) return;
		dirty.current = false;
		edit(isFile);
		select(p);
		show("");
	}
	function action(a: Action) {
		show("");
		switch (a) {
			case "Run tasks":
				show(a);
				break;
			case "Refresh changes":
				to("");
				from("");
				refresh((n) => n + 1);
				break;
			case "New session":
				path(s?.repo || "");
				title("");
				show(a);
				break;
			case "Focus prompt":
				requestAnimationFrame(() => document.getElementById("prompt")?.focus());
				break;
			case "Toggle terminal":
				toggle((v) => !v);
				break;
			case "Files":
			case "Review":
				view(a === "Files");
				break;
			default:
				show(a);
		}
	}
	const cycle = useEffectEvent((back: boolean) => {
		const visible = sessions.filter((r) => !!r.archived === archive);
		if (!visible.length) return;
		const i = visible.findIndex((r) => r.id === id);
		navigate(
			visible[(i + (back ? -1 : 1) + visible.length) % visible.length].id,
		);
	});
	const hotkey = useEffectEvent(action);
	useEffect(() => {
		let last = 0,
			alone = false;
		function panes(e: KeyboardEvent) {
			if (e.key !== "Shift") {
				alone = false;
				last = 0;
			} else if (!e.repeat)
				alone = !e.isComposing && !e.ctrlKey && !e.altKey && !e.metaKey;
			if (modal || e.isComposing || e.repeat) return;
			if (e.ctrlKey && e.key === "Tab") {
				e.preventDefault();
				e.stopPropagation();
				cycle(e.shiftKey);
				return;
			}
			if (e.key !== "F6") return;
			e.preventDefault();
			e.stopPropagation();
			const groups = [
				".sessions",
				".tree",
				".activity",
				".work .canvas",
				".work .xterm",
			];
			const i = groups.findIndex((selector) =>
				document.activeElement?.closest(selector),
			);
			for (let n = 1; n <= groups.length; n++) {
				const group = document.querySelector(
					groups[(i + (e.shiftKey ? -n : n) + groups.length) % groups.length],
				);
				if (!group?.getClientRects().length) continue;
				const field =
					group.querySelector<HTMLElement>("#prompt, .selected, textarea") ??
					group.querySelector<HTMLElement>(
						'button:not(:disabled),[tabindex="0"]',
					);
				if (field) {
					field.focus();
					return;
				}
			}
		}
		function down(e: KeyboardEvent) {
			if (e.isComposing || e.repeat || e.defaultPrevented) return;
			if (e.key === "Escape") {
				show("");
				fail("");
				return;
			}
			if (e.key === "Shift") {
				// Shift is tracked during capture, including events consumed by Monaco.
				return;
			}
			alone = false;
			last = 0;
			if (modal) return;
			const a = (Object.keys(bindings) as Action[]).find(
				(k) => bindings[k] === chord(e),
			);
			if (a) {
				e.preventDefault();
				hotkey(a);
			}
		}
		function up(e: KeyboardEvent) {
			if (e.key === "Shift" && alone && !modal) {
				const t = Date.now();
				if (t - last < 400) show("Search everywhere");
				last = t;
				alone = false;
			}
		}
		window.addEventListener("keydown", panes, true);
		window.addEventListener("keydown", down);
		window.addEventListener("keyup", up, true);
		return () => {
			window.removeEventListener("keydown", panes, true);
			window.removeEventListener("keydown", down);
			window.removeEventListener("keyup", up, true);
		};
	}, [modal, bindings]);
	async function pick(r: Result) {
		show("");
		if (r.type === "Command") action(r.label as Action);
		else if (r.id) navigate(r.id, r.seq);
		else if (r.type === "File") view(true, r.label);
		else if (r.type === "Branch") {
			const result = await call("branch", id, r.label);
			setTip({ ...result, name: r.label });
			show("Branch");
		} else {
			const other = sessions.find((x) => x.cwd === r.label);
			if (other) navigate(other.id);
			else {
				title(r.label);
				show(r.type);
			}
		}
	}
	const files = useMemo(() => {
		const files = new Set<string>();
		if (editing)
			for (const f of meta?.files || [])
				if (f.startsWith(dir)) {
					const sub = f.slice(dir.length);
					files.add(sub.includes("/") ? `${sub.split("/")[0]}/` : sub);
				}
		return [...files].sort();
	}, [dir, editing, meta]);
	const points = detail.points;
	return (
		<main>
			<header className="bar">
				<div className="brand">
					<PanelsTopLeft /> Grove
				</div>
				<button
					type="button"
					onClick={() => action("New session")}
					title={s?.repo}
				>
					<FolderOpen />
					{s ? short(s.repo) : tr("リポジトリを開く", "Open repository")}
				</button>
				<button
					type="button"
					className="search"
					onClick={() => show("Search everywhere")}
				>
					<Search /> {ja("Search everywhere")} <kbd>⇧ ⇧</kbd>
				</button>
				<button
					type="button"
					title={ja("Run tasks")}
					data-testid="run-tasks"
					disabled={!s}
					onClick={() => show("Run tasks")}
				>
					<Run />
				</button>
				<button
					type="button"
					title={ja("Commands")}
					onClick={() => show("Commands")}
				>
					<Command />
				</button>
				<button
					type="button"
					title={ja("Toggle terminal")}
					className={terminal ? "selected" : ""}
					onClick={() => toggle(!terminal)}
				>
					<TerminalSquare />
				</button>
				<button
					type="button"
					title={ja("Key bindings")}
					data-testid="settings"
					onClick={() => show("Key bindings")}
				>
					<Settings2 />
				</button>
			</header>
			<div
				className="layout"
				style={{
					gridTemplateColumns: `min(${left}px,25vw) 4px min(${middle}px,36vw) 4px 1fr`,
				}}
			>
				<aside>
					<div className="bar caption">
						{archive
							? tr("アーカイブ", "Archive")
							: tr("セッション", "Sessions")}
						<div className="push" />
						<button
							type="button"
							title={
								archive
									? tr("セッションに戻る", "Show sessions")
									: tr("アーカイブを表示", "Show archive")
							}
							onClick={() => hide(!archive)}
						>
							<Archive />
						</button>
						<button
							type="button"
							title={ja("New session")}
							onClick={() => action("New session")}
						>
							<Plus />
						</button>
					</div>
					<section
						className="sessions"
						aria-label={tr("セッション一覧", "Session list")}
					>
						{sessions
							.filter((r) => !!r.archived === archive)
							.map((r) => (
								<button
									type="button"
									key={r.id}
									className={r.id === id ? "selected" : ""}
									onClick={() => navigate(r.id)}
									title={r.cwd}
									aria-current={r.id === id ? "true" : undefined}
								>
									<i className={r.state} />
									<span className="ellipsis">
										{r.name}
										<small>
											{short(r.repo)} · {ja(r.state)}
										</small>
									</span>
								</button>
							))}
					</section>
					{s && (
						<div className="bar manage">
							<button
								type="button"
								onClick={() => {
									title(s.name);
									show("Rename");
								}}
							>
								<Pencil />
								{tr("名前を変更", "Rename")}
							</button>
							<button
								type="button"
								disabled={active}
								onClick={() => {
									void call("archive", id, !s.archived);
									hide(!s.archived);
								}}
							>
								<Archive />
								{s.archived
									? tr("復元", "Restore")
									: tr("アーカイブ", "Archive")}
							</button>
						</div>
					)}
					<div className="tabs">
						<button
							type="button"
							className={!editing ? "active" : ""}
							onClick={() => view(false)}
						>
							{tr("変更", "Changes")} {changes.length}
						</button>
						<button
							type="button"
							className={editing ? "active" : ""}
							onClick={() => view(true)}
						>
							{tr("ファイル", "Files")}
						</button>
						<button
							type="button"
							title={ja("Refresh changes")}
							onClick={() => action("Refresh changes")}
						>
							<RefreshCw />
						</button>
					</div>
					<Tree
						key={JSON.stringify([id, dir, editing])}
						editing={editing}
						changes={changes}
						files={files}
						current={current}
						dir={dir}
						folder={folder}
						view={view}
					/>
				</aside>
				<Grip value={left} set={width} min={180} max={400} />
				{s ? (
					<Activity
						key={id + String(until ?? "")}
						detail={detail}
						s={s}
						until={until}
						page={page}
						rev={meta?.rev || ""}
						open={(n) => {
							if (safe()) {
								dirty.current = false;
								from(n.base === s.base ? "" : n.base);
								to(n.target === meta?.rev ? "" : n.target);
								edit(false);
								select(n.path);
								jump({ ...n });
							}
						}}
					/>
				) : (
					<div />
				)}
				<Grip value={middle} set={size} min={280} max={680} />
				<section className="panel work">
					<div className="tabs">
						<SquareStack />
						{editing ? tr("エディター", "Editor") : tr("レビュー", "Review")}
						<ChevronRight />
						<span className="ellipsis">{current || s?.name}</span>
						<div className="push" />
						{!editing && (
							<>
								<button
									type="button"
									title={tr("左右に並べる", "Side by side")}
									className={split ? "selected" : ""}
									onClick={() => divide(true)}
								>
									<Columns2 />
								</button>
								<button
									type="button"
									title={tr("統合表示", "Unified")}
									className={!split ? "selected" : ""}
									onClick={() => divide(false)}
								>
									<Rows2 />
								</button>
							</>
						)}
					</div>
					{!editing && (
						<div className="bar revisions">
							<GitCommitHorizontal />
							<select
								aria-label={tr("比較元", "From")}
								value={old}
								onChange={(e) => from(e.target.value)}
							>
								<option value="">
									{tr("基準", "Base")} · {s?.base.slice(0, 7)}
								</option>
								{tip && (
									<option value={tip.hash}>
										{tip.name} · {tip.hash.slice(0, 7)}
									</option>
								)}
								{points.map((p) => (
									<option key={p.rev + p.label + p.time} value={p.rev}>
										{ja(p.label)} {clock(p.time)} · {p.rev.slice(0, 7)}
									</option>
								))}
							</select>
							→
							<select
								aria-label={tr("比較先", "To")}
								value={target}
								onChange={(e) => to(e.target.value)}
							>
								<option value="">
									{tr("作業ツリー", "Worktree")} · {meta?.rev.slice(0, 7)}
								</option>
								{points.map((p) => (
									<option key={p.rev + p.label + p.time} value={p.rev}>
										{ja(p.label)} {clock(p.time)} · {p.rev.slice(0, 7)}
									</option>
								))}
							</select>
							{current && (
								<button
									type="button"
									title={tr("エディターで開く", "Open in editor")}
									onClick={() => view(true, current)}
								>
									<FileCode2 />
								</button>
							)}
						</div>
					)}
					<div className="canvas">
						<Suspense
							fallback={
								<div className="hint">
									{tr("エディターを開いています…", "Opening editor…")}
								</div>
							}
						>
							{current && data?.key === key ? (
								isImage ? (
									<div className="image-preview">
										{warning || (
											<img
												src={data.after}
												alt={current}
												onError={() =>
													warn(
														tr(
															"画像を読み込めませんでした",
															"Could not load the image",
														),
													)
												}
											/>
										)}
									</div>
								) : (
									<Code
										revisionKey={key}
										anchor={
											anchor?.path === current && anchor.target === rev
												? anchor
												: undefined
										}
										session={id}
										key={key}
										path={current}
										before={data.before}
										after={data.after}
										split={split}
										onDirty={(d) => {
											dirty.current = d;
										}}
										onSave={
											compiled
												? undefined
												: async (text) => {
														await call("write", id, current, data.after, text);
														load((now) =>
															now?.key === key ? { ...data, after: text } : now,
														);
														refresh((n) => n + 1);
													}
										}
										onComment={
											editing
												? undefined
												: (side, start, end, code, text) =>
														call("note", id, {
															path: current,
															oldPath: previous ?? current,
															side,
															start,
															end,
															code,
															text,
															base,
															target: rev,
														})
										}
									/>
								)
							) : (
								<div className="blank">
									<Check />
									{warning ||
										(current
											? tr("読み込み中…", "Loading…")
											: editing
												? tr("ファイルを選択してください", "Choose a file")
												: tr("変更はありません", "No changes to review"))}
								</div>
							)}
						</Suspense>
					</div>
					{s && terminal && (
						<Grip vertical value={bottom} set={height} min={110} max={450} />
					)}
					{opened.map((sid) => (
						<div
							key={sid}
							hidden={!terminal || sid !== id}
							style={{ height: bottom, maxHeight: "45vh" }}
						>
							<Suspense>
								<Shell id={sid} />
							</Suspense>
						</div>
					))}
				</section>
			</div>
			<footer className="bar">
				<GitBranch />
				{meta?.branch === "(detached)"
					? tr("ブランチ未選択", "Detached HEAD")
					: meta?.branch}
				<GitCommitHorizontal />
				{meta?.head.slice(0, 8)}
				{updating && <span role="status">{tr("更新中…", "Refreshing…")}</span>}
				<span className="push ellipsis">{s?.cwd}</span>
			</footer>
			{modal && (
				<Modal key={modal} title={ja(modal)} close={() => show("")}>
					{error && (
						<button type="button" className="toast" onClick={() => fail("")}>
							{error} ×
						</button>
					)}
					{modal === "Run tasks" ? (
						s ? (
							<RunTasks
								id={id}
								busy={active || !!s.archived}
								done={() => {
									page(undefined);
									show("");
								}}
							/>
						) : (
							<section className="dialog">
								{tr("セッションを選んでください", "Choose a session")}
							</section>
						)
					) : ["Commands", "Search everywhere"].includes(modal) ? (
						<Palette
							sessions={sessions}
							meta={meta}
							select={pick}
							commands={modal === "Commands"}
							bindings={bindings}
						/>
					) : (
						<section className="dialog">
							<h3>{ja(modal)}</h3>
							{modal === "Key bindings" ? (
								<>
									<label className="bar">
										言語 / Language
										<select
											aria-label="言語 / Language"
											className="push"
											value={english ? "en" : "ja"}
											onChange={(e) => {
												if (dirty.current) {
													fail(
														tr(
															"先にファイルを保存してください",
															"Save the file first",
														),
													);
													return;
												}
												localStorage.setItem("grove.locale", e.target.value);
												dirty.current = false;
												location.reload();
											}}
										>
											<option value="ja">日本語</option>
											<option value="en">English</option>
										</select>
									</label>
									{(Object.keys(bindings) as Action[]).map((a) => (
										<label className="bar" key={a}>
											{ja(a)}
											<input
												className="push"
												readOnly
												value={bindings[a]}
												onKeyDown={(e) => {
													if (
														[
															"Control",
															"Alt",
															"Meta",
															"Shift",
															"Tab",
															"Escape",
														].includes(e.key)
													)
														return;
													e.preventDefault();
													if (!e.ctrlKey && !e.altKey && !e.metaKey) return;
													const next = chord(e.nativeEvent);
													const conflict = (
														Object.keys(bindings) as Action[]
													).find((k) => k !== a && bindings[k] === next);
													if (conflict) {
														fail(
															tr(
																"すでに割り当て済み　",
																"Already assigned to ",
															) + ja(conflict),
														);
														return;
													}
													fail("");
													bind({ ...bindings, [a]: next });
												}}
											/>
										</label>
									))}
									<button type="button" onClick={() => bind(shortcuts)}>
										{tr("初期設定に戻す", "Reset defaults")}
									</button>
								</>
							) : ["Rename", "New session"].includes(modal) ? (
								<form
									onSubmit={async (e) => {
										e.preventDefault();
										if (busy) return;
										lock(true);
										try {
											if (modal === "Rename") {
												await call("rename", id, name);
												show("");
											} else {
												const r = await call("create", repo, name);
												hide(false);
												navigate(r.id);
											}
										} finally {
											lock(false);
										}
									}}
								>
									{modal === "New session" && (
										<>
											<label htmlFor="repository">
												{tr("Git リポジトリ", "Git repository")}
											</label>
											<div className="bar">
												<input
													id="repository"
													required
													autoFocus
													data-testid="repo"
													placeholder="/path/to/repository"
													value={repo}
													onChange={(e) => path(e.target.value)}
												/>
												<button
													type="button"
													onClick={async () =>
														path((await call("choose")) || repo)
													}
												>
													<FolderOpen />
													{tr("参照", "Browse")}
												</button>
											</div>
										</>
									)}
									<label htmlFor="sessionName">
										{tr("セッション名", "Session name")}
									</label>
									<input
										id="sessionName"
										autoFocus={modal === "Rename"}
										value={name}
										placeholder={tr("任意", "Optional")}
										onChange={(e) => title(e.target.value)}
									/>
									{modal === "New session" && (
										<p>
											{tr(
												"信頼できるリポジトリを選択してください。HEAD から専用の作業ツリーを作成します。無視対象を除く未追跡ファイルも履歴に残ります。",
												"Choose a trusted repository. Grove creates a worktree from HEAD. History includes untracked files unless Git ignores them.",
											)}
										</p>
									)}
									<div className="bar">
										<button type="button" onClick={() => show("")}>
											{tr("キャンセル", "Cancel")}
										</button>
										<button
											type="submit"
											className="primary push"
											disabled={busy}
											data-testid="create"
										>
											{busy
												? tr("処理中…", "Opening…")
												: modal === "Rename"
													? tr("保存", "Save")
													: tr("セッションを作成", "Create session")}
										</button>
									</div>
								</form>
							) : modal === "Branch" && tip ? (
								<>
									<pre>
										{tip.name} · {tip.hash.slice(0, 12)}
										{"\n"}
										{tip.subject}
									</pre>
									<button
										type="button"
										onClick={() => {
											if (!safe()) return;
											dirty.current = false;
											edit(false);
											from(tip.hash);
											to("");
											select("");
											show("");
										}}
									>
										{tr("作業ツリーと比較", "Compare with working tree")}
									</button>
								</>
							) : (
								<pre>{name}</pre>
							)}
						</section>
					)}
				</Modal>
			)}
			{error && !modal && (
				<button type="button" className="toast" onClick={() => fail("")}>
					{error} ×
				</button>
			)}
		</main>
	);
}
const host = document.getElementById("root");
if (host) createRoot(host).render(<App />);
