import {
	editor,
	KeyCode,
	KeyMod,
	Uri,
} from "monaco-editor/editor/editor.api.js";
import { useLayoutEffect, useRef, useState } from "react";
import { type Draft, getDraft, putDraft } from "./drafts.ts";
import { monitor } from "./editorTools.ts";
import { useInspection } from "./Inspection.tsx";
import { Save } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { DraftRecovery } from "./DraftRecovery.tsx";
import {
	editorAction,
	editorError,
	editorFrame,
	editorHost,
	editorToolbar,
} from "./editorStyles.ts";
import { language, options } from "./monaco.ts";

const DRAFT_DEBOUNCE_MS = 180;
export type FileEditorProps = {
	session: string;
	path: string;
	after: string;
	onSave?: (text: string) => Promise<void>;
	onDirty?: (dirty: boolean) => void;
};
export function FileEditor(props: FileEditorProps) {
	const { path, after, onSave } = props;
	const [backup, recover] = useState<Draft>();
	const [written, mark] = useState(false);
	const [dirty, setDirty] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const host = useRef<HTMLDivElement>(null);
	const latest = useRef(props);
	const save = useRef<() => void>(() => {});
	const editing = useRef<editor.IStandaloneCodeEditor | null>(null);
	const tools = useInspection(path, editing);
	const callbacks = useRef(tools);
	callbacks.current = tools;

	useLayoutEffect(() => {
		latest.current = props;
	});

	useLayoutEffect(() => {
		if (!host.current) return;
		const lang = language(path);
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
					if (model.isDisposed()) return;
					setError(String(e));
					pane.updateOptions({ readOnly: false });
				});
		}

		function update() {
			callbacks.current.closePreview();
			mark(false);
			sequence++;
			clearTimeout(pending);
			pending = setTimeout(checkpoint, DRAFT_DEBOUNCE_MS);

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
		const saveAction = latest.current.onSave
			? pane.addAction({
					id: "grove.file.save",
					label: tr("保存", "Save"),
					keybindings: [KeyMod.CtrlCmd | KeyCode.KeyS],
					run: persist,
				})
			: undefined;
		return () => {
			if (pending) checkpoint();
			stop();
			editing.current = null;
			listener.dispose();
			saveAction?.dispose();
			pane.dispose();
			model.dispose();
		};
	}, [path]);
	return (
		<div className={editorFrame}>
			<div className={editorToolbar}>
				<span>
					{dirty
						? written
							? tr("未保存・下書きあり", "Modified · backed up")
							: tr("未保存", "Modified")
						: onSave
							? tr("保存済み", "Saved")
							: tr("読み取り専用", "Read only")}
				</span>
				<span className="gc-spacer flex-1" />
				{onSave && tools.toolbar}
				{onSave && (
					<button
						className={editorAction}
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
				<DraftRecovery
					backup={backup}
					after={after}
					onRestore={() => {
						const pane = editing.current;
						const model = pane?.getModel();
						if (pane && model) {
							pane.updateOptions({ readOnly: false });
							const restored = pane.executeEdits("recover", [
								{ range: model.getFullModelRange(), text: backup.text },
							]);
							if (!restored) {
								pane.updateOptions({ readOnly: true });
								setError(tr("復元に失敗しました。", "Restore failed."));
								return;
							}
							recover(undefined);
							pane.focus();
						}
					}}
					onDiscard={async () => {
						await putDraft(backup.key, after, after);
						editing.current?.updateOptions({ readOnly: false });
						recover(undefined);
					}}
				/>
			)}
			<div className={editorHost} ref={host} />
			{tools.panel}
			{error && (
				<div role="alert" className={editorError}>
					{error}
				</div>
			)}
		</div>
	);
}
