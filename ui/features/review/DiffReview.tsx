import { editor, KeyCode, KeyMod } from "monaco-editor/editor/editor.api.js";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import {
	ChevronDown,
	ChevronUp,
	MessageSquarePlus,
} from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { reviewLanguage } from "../editor/languages.ts";
import {
	editorAction,
	editorError,
	editorFrame,
	editorHost,
	editorToolbar,
} from "../editor/editorStyles.ts";
import { language, options } from "../editor/monaco.ts";
import { CommentForm, readNote } from "./CommentForm.tsx";
import {
	type AddComment,
	type Anchor,
	anchor,
	type Side,
} from "./selection.ts";

const FOLDING_LIMIT_UTF16 = 1_000_000;
const DIFF_CONTEXT_LINES = 5;
export type DiffReviewProps = {
	revisionKey: string;
	path: string;
	before: string;
	after: string;
	split: boolean;
	anchor?: Omit<Anchor, "code">;
	onComment?: AddComment;
};
export function DiffReview(props: DiffReviewProps) {
	const { path, before, after, split, onComment } = props;
	const noteKey = `grove.note.${props.revisionKey}`;
	const [draft, setDraft] = useState<Anchor | undefined>(() =>
		onComment ? readNote(noteKey)?.anchor : undefined,
	);
	const [error, setError] = useState("");
	const [count, setCount] = useState<number>();
	const host = useRef<HTMLDivElement>(null);
	const diff = useRef<editor.IStandaloneDiffEditor | null>(null);
	const active = useRef<Side>("new");
	const deletedZone = useRef(false);
	const latest = useRef(props);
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

		const lang = reviewLanguage(language(path));
		const view = editor.createDiffEditor(host.current, {
			...options,
			readOnly: true,
			renderValidationDecorations: "off",
			renderSideBySide: latest.current.split,
			useInlineViewWhenSpaceIsLimited: false,
			ignoreTrimWhitespace: false,
			renderOverviewRuler: false,
			hideUnchangedRegions: {
				enabled:
					before.length + latest.current.after.length < FOLDING_LIMIT_UTF16,
				contextLineCount: DIFF_CONTEXT_LINES,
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
			// Cancel pending diff work before releasing either text model.
			comparison.dispose();
			original.dispose();
			modified.dispose();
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
			active.current = point.side;
			deletedZone.current = false;
			pane.revealLineInCenter(point.start);
			pane.setSelection({
				startLineNumber: point.start,
				endLineNumber: point.end,
				startColumn: 1,
				endColumn: pane.getModel()?.getLineMaxColumn(point.end) ?? 1,
			});
		};
		reveal();
		const revealListener = view.onDidUpdateDiff(reveal);
		return () => revealListener.dispose();
	}, [props.anchor]);
	function step(direction: "previous" | "next") {
		active.current = "new";
		diff.current?.goToDiff(direction);
		diff.current?.getModifiedEditor().focus();
	}
	return (
		<div className={editorFrame}>
			<div className={editorToolbar}>
				<button
					className={editorAction}
					type="button"
					aria-label={tr("前の変更箇所", "Previous change")}
					onClick={() => step("previous")}
				>
					<ChevronUp size={15} />
				</button>
				<button
					className={editorAction}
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
				<span className="gc-spacer flex-1" />
				{onComment && (
					<button
						className={editorAction}
						type="button"
						disabled={!!draft}
						onClick={comment}
						title={tr("行を選択して Alt+C", "Select lines and press Alt+C")}
					>
						<MessageSquarePlus size={14} />
						{tr("コメント", "Comment")} <kbd>Alt C</kbd>
					</button>
				)}
			</div>
			<div className={editorHost} ref={host} />
			{error && (
				<div role="alert" className={editorError}>
					{error}
				</div>
			)}
			{draft && onComment && (
				<CommentForm
					noteKey={noteKey}
					draft={draft}
					onComment={onComment}
					onClose={() => setDraft(undefined)}
					setError={setError}
				/>
			)}
		</div>
	);
}
