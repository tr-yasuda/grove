import { useEffect, useMemo, useRef, useState } from "react";
import type { Session } from "../../../src/store.ts";
import type { Detail } from "../activity/Activity.tsx";
import { type Change, call, type Meta } from "../../shared/bridge.ts";
import { usePref } from "../../shared/common.tsx";
import { tr } from "../../shared/ja.ts";
import { Views } from "./switching.ts";

// Coalesce bursts of streaming notifications before querying the store.
const SESSION_REFRESH_DELAY_MS = 85;
const emptyDetail = { events: [], notes: [], points: [], asks: [] };
export function useWorkspace() {
	const [sessions, setSessions] = useState<Session[]>([]),
		[id, selectSession] = usePref("current", "");
	const selectedSession = sessions.find((session) => session.id === id);
	const [modal, showModal] = useState(""),
		[error, reportError] = useState("");
	const [archive, showArchive] = usePref("archive", false);
	const [detail, setDetail] = useState<Detail>(emptyDetail),
		[historyCursor, setHistoryCursor] = useState<number>(),
		[meta, setMetadata] = useState<Meta>();
	const [tip, setTip] = useState<{
		hash: string;
		subject: string;
		name: string;
	}>();
	const [baseRevision, setBaseRevision] = useState(""),
		[target, setTargetRevision] = useState(""),
		[changes, setChanges] = useState<Change[]>([]);
	const [editing, setEditing] = usePref("editing", false),
		[file, selectFile] = usePref("selected", ""),
		[dir, setDirectory] = useState("");
	const [preview, setPreview] = useState<{
			key: string;
			before?: string;
			after: string;
		}>(),
		[warning, setWarning] = useState("");
	const [gitVersion, invalidateGit] = useState(0),
		[sessionVersion, invalidateSession] = useState(0);
	const [views] = useState(() => new Views());
	const [anchor, setAnchor] = useState<{
		side: "old" | "new";
		start: number;
		end: number;
		path: string;
		target: string;
	}>();
	const [updating, setRefreshing] = useState(false);
	const dirty = useRef(false);
	function canLeaveFile() {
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
		if (next !== id && !canLeaveFile()) return;
		if (next !== id) {
			dirty.current = false;
			if (meta && !baseRevision && !target)
				views.remember(id, {
					meta,
					file,
					editing,
					dir,
					changes,
					preview,
				});
			const saved = views.take(next);
			setPreview(saved?.preview);
			selectSession(next);
			setTip(undefined);
			setMetadata(saved?.meta);
			setBaseRevision("");
			setTargetRevision("");
			setDirectory(saved?.dir ?? "");
			setEditing(saved?.editing ?? false);
			selectFile(saved?.file ?? "");
			setAnchor(undefined);
			setDetail(emptyDetail);
			setChanges(saved?.changes ?? []);
		}
		showArchive(!!sessions.find((session) => session.id === next)?.archived);
		setHistoryCursor(seq);
		showModal("");
	}
	useEffect(() => {
		const rejection = (event: PromiseRejectionEvent) =>
			reportError(String(event.reason));
		window.addEventListener("unhandledrejection", rejection);
		let timer: ReturnType<typeof setTimeout> | undefined;
		const off = window.grove.on((_, terminalOutput) => {
			if (terminalOutput === undefined)
				timer ??= setTimeout(() => {
					timer = undefined;
					invalidateSession((version) => version + 1);
				}, SESSION_REFRESH_DELAY_MS);
		});
		const preventLoss = (event: BeforeUnloadEvent) => {
			if (dirty.current) event.preventDefault();
		};
		window.addEventListener("beforeunload", preventLoss);
		return () => {
			window.removeEventListener("beforeunload", preventLoss);
			off();
			clearTimeout(timer);
			window.removeEventListener("unhandledrejection", rejection);
		};
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: sessionVersion tracks coalesced IPC notifications.
	useEffect(() => {
		let live = true;
		void call("list").then((rows) => {
			if (live) {
				setSessions(rows);
				if (!rows.length) showModal("New session");
				else if (!rows.some((session) => session.id === id))
					selectSession(rows[0].id);
			}
		});
		if (id)
			void call("detail", id, historyCursor).then((sessionDetail) => {
				if (live) setDetail(sessionDetail);
			});
		return () => {
			live = false;
		};
	}, [sessionVersion, id, historyCursor, selectSession]);
	const lastTurn = detail.points.find(
		(checkpoint) => checkpoint.label === "After",
	)?.time;
	const active =
		selectedSession?.state === "running" ||
		selectedSession?.state === "waiting";
	const known = !!selectedSession,
		paused = active && !!meta;
	// biome-ignore lint/correctness/useExhaustiveDependencies: gitVersion and checkpoint timestamp explicitly invalidate the Git cache.
	useEffect(() => {
		if (!known || paused) {
			setRefreshing(false);
			return;
		}
		let live = true;
		setRefreshing(true);
		void call("inspect", id)
			.then((latestMetadata) => {
				if (live) {
					setMetadata((previousMetadata) =>
						previousMetadata &&
						previousMetadata.files.length === latestMetadata.files.length &&
						previousMetadata.files.every(
							(path, index) => latestMetadata.files[index] === path,
						)
							? { ...latestMetadata, files: previousMetadata.files }
							: latestMetadata,
					);
					invalidateSession((version) => version + 1);
				}
			})
			.catch((error) => {
				if (live) {
					setMetadata(undefined);
					setChanges([]);
					reportError(String(error));
				}
			})
			.finally(() => {
				if (live) setRefreshing(false);
			});
		return () => {
			live = false;
		};
	}, [known, id, paused, active, gitVersion, lastTurn]);
	const base = baseRevision || selectedSession?.base || "",
		rev = target || meta?.rev || "";
	useEffect(() => {
		let live = true;
		if (base && rev)
			void call("changes", id, base, rev)
				.then((fileChanges) => {
					if (live) setChanges(fileChanges);
				})
				.catch((error) => {
					if (live) {
						setChanges([]);
						reportError(String(error));
					}
				});
		return () => {
			live = false;
		};
	}, [base, rev, id]);
	const selectedChange =
		changes.find((change) => change.path === file) ?? changes[0];
	const current = editing ? file : selectedChange?.path,
		previous = editing ? "" : selectedChange?.oldPath;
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
		setWarning("");
		if (current && !editing && preview?.key === key) return;
		if (current) {
			const read = isImage
				? call("image", id, current).then((after) => ({ after }))
				: compiled
					? call("bytecode", id, current).then((after) => ({ after }))
					: editing
						? call("read", id, current).then((after) => ({ after }))
						: call("diff", id, base, rev, current, previous ?? current);
			void read
				.then((content) => {
					if (live) setPreview({ ...content, key });
				})
				.catch((error) => {
					if (live) setWarning(String(error));
				});
		}
		return () => {
			live = false;
		};
	}, [key]);
	function openView(isFile: boolean, path = "") {
		if (editing === isFile && path === file) {
			showModal("");
			return;
		}
		if (!canLeaveFile()) return;
		dirty.current = false;
		setEditing(isFile);
		selectFile(path);
		showModal("");
	}
	const files = useMemo(() => {
		const files = new Set<string>();
		if (editing)
			for (const filePath of meta?.files || [])
				if (filePath.startsWith(dir)) {
					const relativePath = filePath.slice(dir.length);
					files.add(
						relativePath.includes("/")
							? `${relativePath.split("/")[0]}/`
							: relativePath,
					);
				}
		return [...files].sort();
	}, [dir, editing, meta?.files]);

	function cycleSession(back: boolean) {
		const visibleSessions = sessions.filter(
			(session) => !!session.archived === archive,
		);
		if (!visibleSessions.length) return;
		const selectedIndex = visibleSessions.findIndex(
			(session) => session.id === id,
		);
		if (selectedIndex < 0) {
			navigate(visibleSessions[back ? visibleSessions.length - 1 : 0].id);
			return;
		}
		navigate(
			visibleSessions[
				(selectedIndex + (back ? -1 : 1) + visibleSessions.length) %
					visibleSessions.length
			].id,
		);
	}
	function compare(branch: string) {
		if (!canLeaveFile()) return;
		dirty.current = false;
		setEditing(false);
		setBaseRevision(branch);
		setTargetRevision("");
		selectFile("");
		showModal("");
	}
	function openNote(note: Detail["notes"][number]) {
		if (!selectedSession) return;
		if (canLeaveFile()) {
			dirty.current = false;
			setBaseRevision(note.base === selectedSession.base ? "" : note.base);
			setTargetRevision(note.target === meta?.rev ? "" : note.target);
			setEditing(false);
			selectFile(note.path);
			setAnchor({ ...note });
			return true;
		}
	}
	function refreshChanges() {
		setTargetRevision("");
		setBaseRevision("");
		invalidateGit((version) => version + 1);
	}
	return {
		sessions,
		id,
		selectedSession,
		modal,
		showModal,
		error,
		reportError,
		archive,
		showArchive,
		detail,
		historyCursor,
		setHistoryCursor,
		meta,
		tip,
		setTip,
		baseRevision,
		setBaseRevision,
		target,
		setTargetRevision,
		changes,
		editing,
		dir,
		setDirectory,
		updating,
		navigate,
		active,
		current,
		openView,
		files,
		cycleSession,
		compare,
		openNote,
		refreshChanges,
		canvas: {
			id,
			current,
			preview,
			key,
			isImage,
			warning,
			setWarning,
			anchor,
			rev,
			compiled,
			dirty,
			editing,
			setPreview,
			invalidateGit,
			base,
			previous,
		},
	};
}
