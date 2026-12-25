/// <reference types="vite/client" />
import { getDraft, putDraft, type Draft } from "./drafts.ts";
import { tr } from "./ja.ts";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { ChevronUp, ChevronDown, MessageSquarePlus, Save } from "./icons.ts";
import {
	editor,
	Uri,
	languages,
	KeyCode,
	KeyMod,
} from "monaco-editor/editor/editor.api.js";
import { reviewLanguage } from "./languages.ts";
import { monitor } from "./editorTools.ts";
import { useInspection } from "./Inspection.tsx";
import "monaco-editor/basic-languages/monaco.contribution.js";
import "../node_modules/monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.css";
import "monaco-editor/editor/contrib/find/browser/findController.js";
import "monaco-editor/editor/contrib/clipboard/browser/clipboard.js";
import "monaco-editor/editor/contrib/wordOperations/browser/wordOperations.js";
import "monaco-editor/editor/contrib/linesOperations/browser/linesOperations.js";
import "monaco-editor/editor/contrib/comment/browser/comment.js";
import "monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js";
import "./code.css";

editor.defineTheme("grove", {
	base: "vs-dark",
	inherit: true,
	rules: [
		{ token: "comment", foreground: "7D9589" },
		{ token: "keyword", foreground: "C2A6EA" },
		{ token: "string", foreground: "D7BB94" },
		{ token: "number", foreground: "8CCCB0" },
	],
	colors: {
		"editor.background": "#121514",
		"editor.foreground": "#D7DFDB",
		"editorLineNumber.foreground": "#707C76",
		"editorLineNumber.activeForeground": "#C3D6CE",
		"editor.lineHighlightBackground": "#1A211E",
		"editor.selectionBackground": "#235A48",
		"editor.inactiveSelectionBackground": "#224636",
		"editorCursor.foreground": "#58C794",
		"diffEditor.insertedLineBackground": "#227C503D",
		"diffEditor.removedLineBackground": "#923F473D",
		"diffEditor.insertedTextBackground": "#379E664A",
		"diffEditor.removedTextBackground": "#D2656D47",
		focusBorder: "#307556",
	},
});
function focusNote(node: HTMLTextAreaElement | null) {
	node?.focus();
}
type Side = "old" | "new";
type Anchor = { side: Side; start: number; end: number; code: string };
type Props = {
	revisionKey: string;
	session: string;
	anchor?: Pick<Anchor, "side" | "start" | "end">;
	path: string;
	before?: string;
	after: string;
	split: boolean;
	onComment?: (
		side: Side,
		start: number,
		end: number,
		code: string,
		text: string,
	) => Promise<void>;
	onSave?: (text: string) => Promise<void>;
	onDirty?: (dirty: boolean) => void;
};

function language(path: string) {
	const name = path.split("/").pop()?.toLowerCase() ?? "";
	if (/\.jsonc?$/.test(name)) return "json";
	if (/\.(tsx|mts|cts)$/.test(name)) return "typescript";
	if (/\.(jsx|mjs|cjs)$/.test(name)) return "javascript";
	if (/\.[cm]ts$/.test(name)) return "typescript";
	return (
		languages
			.getLanguages()
			.find(
				(l) =>
					l.filenames?.some((f) => f.toLowerCase() === name) ||
					l.extensions?.some((ext) => name.endsWith(ext)),
			)?.id ?? "plaintext"
	);
}

function anchor(pane: editor.ICodeEditor, side: Side): Anchor | undefined {
	const model = pane.getModel();
	const sel = pane.getSelection();
	if (!model || !sel || !model.getValueLength()) return;
	const start = sel.startLineNumber;
	// Selecting to column 1 excludes that last line.
	const end =
		sel.endColumn === 1 && sel.endLineNumber > start
			? sel.endLineNumber - 1
			: sel.endLineNumber;
	const code = model.getValueInRange({
		startLineNumber: start,
		startColumn: 1,
		endLineNumber: end,
		endColumn: model.getLineMaxColumn(end),
	});
	return { start, end, side, code };
}

export function Code(props: Props) {
	const { path, before, after, split, onComment, onSave } = props;
	const [backup, recover] = useState<Draft>();
	const [written, mark] = useState(false);
	const noteKey = `grove.note.${props.revisionKey}`;
	const [draft, setDraft] = useState<Anchor | undefined>(() => {
		if (!onComment) return;
		try {
			const saved = JSON.parse(localStorage.getItem(noteKey) ?? "null");
			if (saved?.text && saved.anchor) return saved.anchor;
		} catch {}
	});
	function initialText() {
		try {
			return JSON.parse(localStorage.getItem(noteKey) ?? "null")?.text ?? "";
		} catch {
			return "";
		}
	}
	function clearNote() {
		try {
			localStorage.removeItem(noteKey);
		} catch (err) {
			setError(String(err));
		}
		setDraft(undefined);
	}

	const [dirty, setDirty] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [count, setCount] = useState<number>();
	const host = useRef<HTMLDivElement>(null);
	const diff = useRef<editor.IStandaloneDiffEditor | null>(null);
	const active = useRef<Side>("new");
	const deletedZone = useRef(false);
	const latest = useRef(props);
	const save = useRef<() => void>(() => {});
	const reviewing = before !== undefined;
	const editing = useRef<editor.IStandaloneCodeEditor | null>(null);
	const tools = useInspection(path, editing);
	const callbacks = useRef(tools);
	callbacks.current = tools;

	useLayoutEffect(() => {
		latest.current = props;
	});
	const comment = useCallback(() => {
		const view = diff.current;
		if (
			!view ||
			!latest.current.onComment ||
			document.getElementById("gc-comment")
		)
			return;
		if (!latest.current.split && deletedZone.current) {
			setError(
				tr(
					"削除した行は左右表示に切り替えて、変更前のペインから選択してください。",
					"Select deleted lines on the original side in split view.",
				),
			);
			return;
		}
		const side = active.current;
		const target = anchor(
			side === "old" ? view.getOriginalEditor() : view.getModifiedEditor(),
			side,
		);
		if (!target) {
			setError(
				tr("内容がある側の行を選択してください。", "Select a non-empty side."),
			);
			return;
		}
		setError("");
		setDraft(target);
	}, []);
	useLayoutEffect(() => {
		if (!host.current) return;
		const options: editor.IStandaloneEditorConstructionOptions = {
			theme: "grove",
			automaticLayout: true,
			fontFamily: '"JetBrains Mono", "SFMono-Regular", Consolas, monospace',
			fontSize: 13,
			lineHeight: 21,
			lineNumbersMinChars: 3,
			minimap: { enabled: false },
			scrollBeyondLastLine: false,
			padding: { top: 8, bottom: 8 },
			stickyScroll: { enabled: false },
			renderLineHighlight: "all",
			fixedOverflowWidgets: true,
			contextmenu: true,
			links: false,
			unicodeHighlight: { ambiguousCharacters: false },
		};
		const lang =
			before === undefined ? language(path) : reviewLanguage(language(path));
		if (before !== undefined) {
			const view = editor.createDiffEditor(host.current, {
				...options,
				readOnly: true,
				renderValidationDecorations: "off",
				renderSideBySide: latest.current.split,
				useInlineViewWhenSpaceIsLimited: false,
				ignoreTrimWhitespace: false,
				renderOverviewRuler: false,
				hideUnchangedRegions: {
					enabled: before.length + latest.current.after.length < 1000000,
					contextLineCount: 5,
				},
			});
			diff.current = view;
			// Monaco renders deleted lines in Unified as DOM zones outside the editable model.
			const node = host.current;
			const track = (event: PointerEvent) => {
				deletedZone.current =
					event.target instanceof Element &&
					!!event.target.closest(".line-delete");
				if (deletedZone.current)
					setError(
						tr(
							"削除した行は左右表示に切り替えて、変更前のペインから選択してください。",
							"Select deleted lines on the original side in split view.",
						),
					);
				else setError("");
			};
			node.addEventListener("pointerdown", track, true);
			const original = editor.createModel(before, lang);
			const modified = editor.createModel(latest.current.after, lang);
			active.current = modified.getValueLength() ? "new" : "old";
			for (const side of ["old", "new"] as const) {
				const pane =
					side === "new" ? view.getModifiedEditor() : view.getOriginalEditor();
				pane.onDidFocusEditorText(() => {
					active.current = side;
				});
				pane.addCommand(KeyMod.Alt | KeyCode.KeyC, comment);
			}
			view.onDidUpdateDiff(() => setCount(view.getLineChanges()?.length));
			const comparison = view.createViewModel({ original, modified });
			view.setModel(comparison);
			void view.revealFirstDiff();
			return () => {
				node.removeEventListener("pointerdown", track, true);
				diff.current = null;
				view.setModel(null);
				view.dispose();
				comparison.dispose();
				original.dispose();
				modified.dispose();
			};
		}
		const bufferKey = JSON.stringify([latest.current.session, path]);
		const model = editor.createModel(
			latest.current.after,
			lang,
			Uri.from({ scheme: "file", path: `/${path}` }),
		);
		const pane = editor.create(host.current, {
			...options,
			model,
			readOnly: !latest.current.onSave,
		});
		editing.current = pane;
		const stop = monitor(
			model,
			path,
			latest.current.session,
			callbacks.current.report,
		);
		let cleanVersion = model.getAlternativeVersionId();
		let expected = latest.current.after;
		// Remember the original buffer rather than normalizing line endings on open.
		const normalized = model.getValue(undefined, true) !== expected;
		let changed = false;
		let writing = false;
		let pending: ReturnType<typeof setTimeout> | undefined;
		let sequence = 0;
		function checkpoint() {
			clearTimeout(pending);
			pending = undefined;
			const seq = ++sequence;
			const value = model.getValue(undefined, true);
			void putDraft(bufferKey, expected, value)
				.then(() => {
					if (seq === sequence && !model.isDisposed()) mark(value !== expected);
				})
				.catch((err) => setError(String(err)));
		}
		if (latest.current.onSave) {
			pane.updateOptions({ readOnly: true });
			void getDraft(bufferKey)
				.then((d) => {
					if (model.isDisposed()) return;
					if (d && d.text !== expected) recover(d);
					else {
						if (d) checkpoint();
						pane.updateOptions({ readOnly: false });
					}
				})
				.catch((e) => {
					setError(String(e));
					pane.updateOptions({ readOnly: false });
				});
		}

		function update() {
			callbacks.current.closePreview();
			mark(false);
			sequence++;
			clearTimeout(pending);
			pending = setTimeout(checkpoint, 180);

			const next = model.getAlternativeVersionId() !== cleanVersion;
			if (changed === next) return;
			changed = next;
			setDirty(next);
			latest.current.onDirty?.(next);
		}
		const listener = model.onDidChangeContent(update);
		async function persist() {
			const write = latest.current.onSave;
			if (!write || writing || !changed) return;
			if (normalized) {
				setError(
					tr(
						"改行コードが混在しています。他の行の改行を変えないよう、外部エディターで保存してください。",
						"Mixed line endings. Save externally to preserve unrelated lines.",
					),
				);
				return;
			}
			if (expected !== latest.current.after) {
				setError(
					tr(
						"編集中にファイルが再読み込みされました。編集内容をコピーしてから、ファイルを開き直してください。",
						"File reloaded. Copy edits before reopening.",
					),
				);
				return;
			}
			const text = model.getValue(undefined, true);
			const version = model.getAlternativeVersionId();
			writing = true;
			setBusy(true);
			setError("");
			try {
				await write(text);
				expected = text;
				if (model.isDisposed()) return;
				cleanVersion = version;
				update();
				checkpoint();
			} catch (err) {
				if (!model.isDisposed()) setError(String(err));
			} finally {
				writing = false;
				if (!model.isDisposed()) setBusy(false);
			}
		}
		save.current = persist;
		pane.addCommand(KeyMod.CtrlCmd | KeyCode.KeyS, persist);
		return () => {
			if (pending) checkpoint();
			stop();
			editing.current = null;
			listener.dispose();
			pane.dispose();
			model.dispose();
		};
	}, [path, before, comment]);
	useLayoutEffect(() => {
		diff.current?.updateOptions({ renderSideBySide: split });
		deletedZone.current = false;
		setError("");
		if (!split) active.current = "new";
	}, [split]);
	useLayoutEffect(() => {
		const model = diff.current?.getModel()?.modified;
		if (model && model.getValue(undefined, true) !== after) {
			model.setValue(after);
			setDraft(undefined);
		}
	}, [after]);

	useLayoutEffect(() => {
		const point = props.anchor;
		const view = diff.current;
		if (!point || !view) return;
		const pane =
			point.side === "old"
				? view.getOriginalEditor()
				: view.getModifiedEditor();
		const reveal = () => {
			pane.revealLineInCenter(point.start);
			pane.setSelection({
				startLineNumber: point.start,
				endLineNumber: point.end,
				startColumn: 1,
				endColumn: pane.getModel()?.getLineMaxColumn(point.end) ?? 1,
			});
		};
		reveal();
		const l = view.onDidUpdateDiff(reveal);
		return () => l.dispose();
	}, [props.anchor]);
	function step(direction: "previous" | "next") {
		active.current = "new";
		diff.current?.goToDiff(direction);
		diff.current?.getModifiedEditor().focus();
	}
	return (
		<div className="grove-code">
			<div className="gc-bar">
				{reviewing ? (
					<>
						<button
							type="button"
							aria-label={tr("前の変更箇所", "Previous change")}
							onClick={() => step("previous")}
						>
							<ChevronUp size={15} />
						</button>
						<button
							type="button"
							aria-label={tr("次の変更箇所", "Next change")}
							onClick={() => step("next")}
						>
							<ChevronDown size={15} />
						</button>
						<span>
							{count === undefined
								? tr("比較中…", "Comparing…")
								: tr(`変更 ${count} か所`, `Changes: ${count}`)}
						</span>
					</>
				) : (
					<span>
						{dirty
							? written
								? tr("未保存・下書きあり", "Modified · backed up")
								: tr("未保存", "Modified")
							: onSave
								? tr("保存済み", "Saved")
								: tr("読み取り専用", "Read only")}
					</span>
				)}
				<span className="gc-spacer" />
				{!reviewing && onSave && tools.toolbar}
				{reviewing && onComment && (
					<button
						type="button"
						disabled={!!draft}
						onClick={comment}
						title={tr("行を選択して Alt+C", "Select lines and press Alt+C")}
					>
						<MessageSquarePlus size={14} />
						{tr("コメント", "Comment")} <kbd>Alt C</kbd>
					</button>
				)}
				{!reviewing && onSave && (
					<button
						type="button"
						disabled={!dirty || busy}
						onClick={() => save.current()}
					>
						<Save size={14} />
						{busy ? tr("保存中…", "Saving…") : tr("保存", "Save")}
					</button>
				)}
			</div>
			{backup && (
				<div className="recovery">
					{backup.base === after
						? tr("未保存の下書きがあります。", "Unsaved draft available.")
						: tr(
								"ディスクの内容が変わりました。下書きをコピーしてから現在の内容と照合してください。",
								"The file changed on disk. Copy the draft before reconciling.",
							)}
					<details>
						<summary>{tr("下書きの内容", "Draft text")}</summary>
						<textarea readOnly value={backup.text} />
					</details>
					{backup.base === after && (
						<button
							type="button"
							onClick={() => {
								const pane = editing.current;
								const model = pane?.getModel();
								if (pane && model) {
									pane.updateOptions({ readOnly: false });
									pane.executeEdits("recover", [
										{ range: model.getFullModelRange(), text: backup.text },
									]);
									recover(undefined);
									pane.focus();
								}
							}}
						>
							{tr("下書きを復元", "Restore draft")}
						</button>
					)}
					<button
						type="button"
						onClick={async () => {
							if (
								!confirm(tr("下書きを破棄しますか？", "Discard saved draft?"))
							)
								return;
							await putDraft(backup.key, after, after);
							editing.current?.updateOptions({ readOnly: false });
							recover(undefined);
						}}
					>
						{tr("下書きを破棄", "Discard draft")}
					</button>
				</div>
			)}
			<div className="gc-host" ref={host} />
			{!reviewing && tools.panel}
			{error && (
				<div role="alert" className="gc-error">
					{error}
				</div>
			)}
			{draft && (
				<form
					className="gc-note"
					onSubmit={async (e) => {
						e.preventDefault();
						const text = String(
							new FormData(e.currentTarget).get("note") ?? "",
						).trim();
						if (!text) return;
						if (busy) return;
						setBusy(true);
						try {
							await onComment?.(
								draft.side,
								draft.start,
								draft.end,
								draft.code,
								text,
							);
							clearNote();
						} catch (err) {
							setError(String(err));
						} finally {
							setBusy(false);
						}
					}}
				>
					<label htmlFor="gc-comment">
						{draft.side === "new"
							? tr("変更後", "After")
							: tr("変更前", "Before")}{" "}
						· L{draft.start}
						{draft.end !== draft.start ? `–${draft.end}` : ""}{" "}
						<code>{draft.code.slice(0, 100)}</code>
					</label>
					<textarea
						id="gc-comment"
						ref={focusNote}
						name="note"
						readOnly={busy}
						defaultValue={initialText()}
						onChange={(e) => {
							try {
								localStorage.setItem(
									noteKey,
									JSON.stringify({ anchor: draft, text: e.target.value }),
								);
							} catch (err) {
								setError(String(err));
							}
						}}
						placeholder={tr(
							"レビューコメントを入力…",
							"Leave a review comment…",
						)}
						required
						rows={3}
						onKeyDown={(e) => {
							e.stopPropagation();
							if (e.nativeEvent.isComposing) return;
							if (e.key === "Escape" && !busy) {
								e.preventDefault();
								clearNote();
							}
							if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
								e.preventDefault();
								e.currentTarget.form?.requestSubmit();
							}
						}}
					/>
					<div>
						<button type="button" disabled={busy} onClick={clearNote}>
							{tr("キャンセル", "Cancel")}
						</button>
						<button type="submit" disabled={busy}>
							{tr("コメントを追加", "Add comment")}
						</button>
					</div>
				</form>
			)}
		</div>
	);
}
