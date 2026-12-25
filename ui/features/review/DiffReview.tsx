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

import {
	Comparison,
	FOLDING_LIMIT_UTF16,
	type ReviewText,
} from "./comparison.ts";
const DIFF_CONTEXT_LINES = 5;
export type DiffReviewProps = ReviewText & {
	path: string;
	split: boolean;
	anchor?: Omit<Anchor, "code">;
	onComment?: AddComment;
};
type DiffHost = {
	node: HTMLDivElement;
	view: editor.IStandaloneDiffEditor;
	comment?: () => void;
	retained?: Comparison;
	disposed: boolean;
};

// Keep Monaco's two editors mounted. Each revision owns only its comparison,
// listeners and review controls, including any in-flight form submissions.
export type LoadingReview = { loading: true; session: string };
export function DiffReview(props: DiffReviewProps | LoadingReview) {
	const host = useRef<HTMLDivElement>(null);
	const [diffHost, setDiffHost] = useState<DiffHost>();
	useLayoutEffect(() => {
		const node = host.current;
		if (!node) return;
		const view = editor.createDiffEditor(node, {
			...options,
			readOnly: true,
			renderValidationDecorations: "off",
			useInlineViewWhenSpaceIsLimited: false,
			ignoreTrimWhitespace: false,
			renderOverviewRuler: false,
		});
		const binding: DiffHost = { node, view, disposed: false };
		// addAction scopes the keybinding to its pane and returns a disposer.
		const commentActions = [
			view.getOriginalEditor(),
			view.getModifiedEditor(),
		].map((pane) =>
			pane.addAction({
				id: "grove.review.comment",
				label: tr("コメントを追加", "Add review comment"),
				keybindings: [KeyMod.Alt | KeyCode.KeyC],
				run: () => binding.comment?.(),
			}),
		);
		setDiffHost(binding);
		return () => {
			binding.disposed = true;
			binding.retained?.dispose();
			binding.retained = undefined;
			for (const action of commentActions) action.dispose();
			view.setModel(null);
			view.dispose();
		};
	}, []);
	useLayoutEffect(() => {
		if (
			diffHost?.retained &&
			diffHost.retained.snapshot.session !== props.session
		) {
			diffHost.retained.dispose();
			diffHost.retained = undefined;
		}
	}, [diffHost, props.session]);
	const loading = "loading" in props;
	return (
		<div className={editorFrame} aria-busy={loading}>
			{loading ? (
				<div className={editorToolbar} role="status">
					{tr("読み込み中…", "Loading…")}
				</div>
			) : (
				diffHost && (
					<RevisionControls
						key={props.revisionKey}
						{...props}
						diffHost={diffHost}
					/>
				)
			)}
			<div className={editorHost} ref={host} />
		</div>
	);
}

function RevisionControls(props: DiffReviewProps & { diffHost: DiffHost }) {
	const { diffHost } = props;
	const { node, view } = diffHost;
	const { path, before, after, split, onComment } = props;
	const noteKey = `grove.note.${props.revisionKey}`;
	const [draft, setDraft] = useState<Anchor | undefined>(() =>
		onComment ? readNote(noteKey)?.anchor : undefined,
	);
	const [error, setError] = useState("");
	const [count, setCount] = useState<number>();

	const active = useRef<Side>("new");
	const deletedZone = useRef(false);
	const latest = useRef(props);
	useLayoutEffect(() => {
		latest.current = props;
	});
	const comment = useCallback(() => {
		if (!latest.current.onComment || document.getElementById("gc-comment"))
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
	}, [view]);
	useLayoutEffect(() => {
		diffHost.comment = comment;
		const lang = reviewLanguage(language(path));
		view.updateOptions({
			hideUnchangedRegions: {
				enabled: before.length + after.length < FOLDING_LIMIT_UTF16,
				contextLineCount: DIFF_CONTEXT_LINES,
			},
		});
		// Monaco renders deleted lines in Unified as DOM zones outside the editable model.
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
		const comparison = diffHost.retained?.matches(latest.current, lang)
			? diffHost.retained
			: new Comparison(view, latest.current, lang);
		if (comparison === diffHost.retained) diffHost.retained = undefined;
		const { modified } = comparison;
		active.current = modified.getValueLength() ? "new" : "old";
		const originalFocus = view.getOriginalEditor().onDidFocusEditorText(() => {
			active.current = "old";
		});
		const modifiedFocus = view.getModifiedEditor().onDidFocusEditorText(() => {
			active.current = "new";
		});
		view.setModel(comparison.viewModel);
		let firstUpdate = true;
		const updateChanges = () => {
			const changes = view.getLineChanges();
			setCount(changes?.length);
			if (!firstUpdate || !changes) return;
			firstUpdate = false;
			// revealFirstDiff waits asynchronously and can scroll a later revision.
			if (!latest.current.anchor && changes[0]) {
				view
					.getModifiedEditor()
					.revealLineInCenter(Math.max(1, changes[0].modifiedStartLineNumber));
			}
		};
		const changesListener = view.onDidUpdateDiff(updateChanges);
		updateChanges();
		return () => {
			diffHost.comment = undefined;
			node.removeEventListener("pointerdown", track, true);
			changesListener.dispose();
			originalFocus.dispose();
			modifiedFocus.dispose();
			if (!diffHost.disposed) view.setModel(null);
			// A detached completed diff can be rebound after Git revalidates the
			// next request. Never retain an incomplete job or any pane listeners.
			if (!diffHost.disposed && comparison.retainable && !firstUpdate) {
				diffHost.retained?.dispose();
				diffHost.retained = comparison;
			} else comparison.dispose();
		};
	}, [path, before, after, comment, node, view, diffHost]);
	useLayoutEffect(() => {
		view.updateOptions({ renderSideBySide: split });
		deletedZone.current = false;
		setError("");
		if (!split) active.current = "new";
	}, [split, view]);

	useLayoutEffect(() => {
		const point = props.anchor;
		if (!point) return;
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
	}, [props.anchor, view]);
	function step(direction: "previous" | "next") {
		active.current = "new";
		view.goToDiff(direction);
		view.getModifiedEditor().focus();
	}
	return (
		<>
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
			{(error || (draft && onComment)) && (
				<div className="order-last">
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
			)}
		</>
	);
}
