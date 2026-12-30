import { editor, KeyCode, KeyMod } from "monaco-editor/editor/editor.api.js";
import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  GitCommitHorizontal,
  MessageSquarePlus,
} from "../../shared/icons.ts";
import type { Change } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { attachTextMateHighlighting } from "../editor/textMate/highlighting.ts";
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
import { coverageTitle, ReviewCoverage } from "./ReviewCoverage.tsx";
import { LineOrigin, originLabel } from "./LineOrigin.tsx";
import type { LineOriginSelection } from "../../../src/modules/review/lineOrigin.ts";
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
const defaultDeletedLineHint = tr(
  "削除した行は左右表示に切り替えて、変更前のペインから選択してください。",
  "Select deleted lines on the original side in split view.",
);
export type DiffReviewProps = ReviewText & {
  path: string;
  oldPath?: string;
  split: boolean;
  modeChange?: Change["modeChange"];
  anchor?: Omit<Anchor, "code">;
  onComment?: AddComment;
  commentDraftStorage?: "memory";
  deletedLineHint?: string;
  waitForDiffNavigation?: boolean;
  validateCommentAnchor?: (target: Anchor) => string | undefined;
  coverageTarget?: string;
  originContext?: Pick<
    LineOriginSelection,
    "base" | "target" | "oldPath" | "head"
  >;
};
// The Monaco instance owns these mutable resources independently of React props.
class DiffHost {
  readonly node: HTMLDivElement;
  readonly view: editor.IStandaloneDiffEditor;
  private comment?: () => void;
  private retained?: Comparison;
  private disposed = false;

  constructor(node: HTMLDivElement, view: editor.IStandaloneDiffEditor) {
    this.node = node;
    this.view = view;
  }

  runComment() {
    this.comment?.();
  }

  dropOtherSession(session?: string) {
    if (this.retained && this.retained.snapshot.session !== session) {
      this.retained.dispose();
      this.retained = undefined;
    }
  }

  attach(
    text: ReviewText,
    languages: { original: string; modified: string },
    comment: () => void,
  ) {
    this.comment = comment;
    if (!this.retained?.matches(text, languages)) {
      return new Comparison(this.view, text, languages);
    }
    const comparison = this.retained;
    this.retained = undefined;
    return comparison;
  }

  detach(comparison: Comparison, complete: boolean) {
    this.comment = undefined;
    if (!this.disposed) this.view.setModel(null);
    // Keep at most one completed comparison after detaching its listeners.
    if (!this.disposed && comparison.retainable && complete) {
      this.retained?.dispose();
      this.retained = comparison;
    } else comparison.dispose();
  }

  dispose() {
    this.disposed = true;
    this.comment = undefined;
    this.retained?.dispose();
    this.retained = undefined;
    this.view.setModel(null);
    this.view.dispose();
  }
}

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
    const binding = new DiffHost(node, view);
    // addAction scopes the keybinding to its pane and returns a disposer.
    const commentActions = [
      view.getOriginalEditor(),
      view.getModifiedEditor(),
    ].map((pane) =>
      pane.addAction({
        id: "grove.review.comment",
        label: tr("コメントを追加", "Add review comment"),
        keybindings: [KeyMod.Alt | KeyCode.KeyC],
        run: () => binding.runComment(),
      }),
    );
    setDiffHost(binding);
    return () => {
      for (const action of commentActions) action.dispose();
      binding.dispose();
    };
  }, []);
  useLayoutEffect(() => {
    diffHost?.dropOtherSession(props.session);
  }, [diffHost, props.session]);
  const loading = "loading" in props;
  return (
    <div className={editorFrame} aria-busy={loading}>
      {loading ? (
        <output className={editorToolbar}>
          {tr("読み込み中…", "Loading…")}
        </output>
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

function missingFinalNewline(text: string) {
  return text.length > 0 && !text.endsWith("\n") && !text.endsWith("\r");
}

function RevisionControls(props: DiffReviewProps & { diffHost: DiffHost }) {
  const { diffHost } = props;
  const { node, view } = diffHost;
  const { session, path, before, after, split, onComment, modeChange } = props;
  const deletedLineHint = props.deletedLineHint ?? defaultDeletedLineHint;
  const clearDeletedLineHint = useCallback(
    (message: string) => (message === deletedLineHint ? "" : message),
    [deletedLineHint],
  );
  const oldPath = props.oldPath ?? props.originContext?.oldPath ?? path;
  const missingBefore = missingFinalNewline(before);
  const missingAfter = missingFinalNewline(after);
  const noteKey =
    props.commentDraftStorage === "memory"
      ? undefined
      : `grove.note.${props.revisionKey}`;
  const [draft, setDraft] = useState<Anchor | undefined>(() =>
    onComment && noteKey ? readNote(noteKey)?.anchor : undefined,
  );
  const [error, setError] = useState("");
  const [originError, setOriginError] = useState("");
  const [origin, setOrigin] = useState<{
    request: LineOriginSelection;
    serial: number;
  }>();
  if (origin && origin.request.head !== props.originContext?.head)
    setOrigin(undefined);
  const [count, setCount] = useState<number>();
  const navigationDisabled = props.waitForDiffNavigation && !count;
  const [coverageComparison, setCoverageComparison] = useState<{
    before: string;
    after: string;
  }>();
  if (
    coverageComparison &&
    (coverageComparison.before !== before || coverageComparison.after !== after)
  )
    setCoverageComparison(undefined);
  const coverageOpen = !!coverageComparison;
  const coverageId = useId();
  const coverageTarget =
    session &&
    props.coverageTarget &&
    /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path) &&
    view
      .getLineChanges()
      ?.some(({ modifiedEndLineNumber }) => modifiedEndLineNumber > 0)
      ? props.coverageTarget
      : undefined;
  const [previousSplit, setPreviousSplit] = useState(split);
  if (previousSplit !== split) {
    setPreviousSplit(split);
    setError("");
    setOriginError("");
  }

  const active = useRef<Side>("new");
  const deletedZone = useRef(false);
  const latest = useRef({ props, draft });
  useLayoutEffect(() => {
    latest.current = { props, draft };
  });
  const readSelection = useCallback(
    (reportError: (message: string) => void) => {
      if (!latest.current.props.split && deletedZone.current) {
        reportError(deletedLineHint);
        return;
      }
      const side = active.current;
      const target = anchor(
        side === "old" ? view.getOriginalEditor() : view.getModifiedEditor(),
        side,
      );
      if (!target) {
        reportError(
          tr(
            "内容がある側の行を選択してください。",
            "Select a non-empty side.",
          ),
        );
        return;
      }
      reportError("");
      return target;
    },
    [deletedLineHint, view],
  );
  const comment = useCallback(() => {
    if (!latest.current.props.onComment || latest.current.draft) return;
    const target = readSelection(setError);
    if (!target) return;
    const problem = latest.current.props.validateCommentAnchor?.(target);
    if (problem) {
      setError(problem);
      return;
    }
    setDraft(target);
  }, [readSelection]);
  function inspectOrigin() {
    if (!props.originContext) return;
    const selected = readSelection(setOriginError);
    if (!selected) {
      setOrigin(undefined);
      return;
    }
    if (selected.start !== selected.end) {
      setOrigin(undefined);
      setOriginError(
        tr(
          "由来を調べる行を1行選んでください。",
          "Select one line to look up.",
        ),
      );
      return;
    }
    const request: LineOriginSelection = {
      ...props.originContext,
      path,
      side: selected.side,
      line: selected.start,
      code: selected.code,
    };
    setOrigin((previous) => ({ request, serial: (previous?.serial ?? 0) + 1 }));
  }
  useLayoutEffect(() => {
    const languages = {
      original: reviewLanguage(language(oldPath)),
      modified: reviewLanguage(language(path)),
    };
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
      setOriginError("");
      const { onComment, originContext, session } = latest.current.props;
      if (deletedZone.current && (onComment || (session && originContext)))
        setError(deletedLineHint);
      else setError("");
    };
    node.addEventListener("pointerdown", track, true);
    const comparison = diffHost.attach(
      latest.current.props,
      languages,
      comment,
    );
    const { modified } = comparison;
    active.current = modified.getValueLength() ? "new" : "old";
    const originalFocus = view.getOriginalEditor().onDidFocusEditorText(() => {
      active.current = "old";
    });
    const modifiedEditor = view.getModifiedEditor();
    const modifiedFocus = modifiedEditor.onDidFocusEditorText(() => {
      active.current = "new";
    });
    const modifiedSelection = modifiedEditor.onDidChangeCursorSelection(
      ({ reason, source, selection, oldSelections }) => {
        if (
          !deletedZone.current ||
          source === "mouse" ||
          source === "api" ||
          reason !== editor.CursorChangeReason.Explicit
        )
          return;
        const previousPosition = oldSelections?.[0]?.getPosition();
        if (
          !previousPosition ||
          selection.getPosition().equals(previousPosition)
        )
          return;
        deletedZone.current = false;
        setError(clearDeletedLineHint);
        setOriginError(clearDeletedLineHint);
      },
    );
    view.setModel(comparison.viewModel);
    const originalHighlight = attachTextMateHighlighting(
      view.getOriginalEditor(),
      oldPath,
    );
    const modifiedHighlight = attachTextMateHighlighting(modifiedEditor, path);
    let firstUpdate = true;
    const updateChanges = () => {
      const changes = view.getLineChanges();
      setCount(changes?.length);
      if (!firstUpdate || !changes) return;
      firstUpdate = false;
      // revealFirstDiff waits asynchronously and can scroll a later revision.
      if (!latest.current.props.anchor && changes[0]) {
        view
          .getModifiedEditor()
          .revealLineInCenter(Math.max(1, changes[0].modifiedStartLineNumber));
      }
    };
    const changesListener = view.onDidUpdateDiff(updateChanges);
    updateChanges();
    return () => {
      node.removeEventListener("pointerdown", track, true);
      changesListener.dispose();
      originalFocus.dispose();
      modifiedFocus.dispose();
      modifiedSelection.dispose();
      originalHighlight?.();
      modifiedHighlight?.();
      diffHost.detach(comparison, !firstUpdate);
    };
  }, [
    path,
    oldPath,
    before,
    after,
    comment,
    node,
    view,
    diffHost,
    deletedLineHint,
    clearDeletedLineHint,
  ]);
  useLayoutEffect(() => {
    view.updateOptions({ renderSideBySide: split });
    deletedZone.current = false;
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
    const modified = view.getModifiedEditor();
    view.goToDiff(direction);
    // Monaco reports deletions at the preceding modified line but navigates
    // to the following line, clamped to the end of the modified model.
    const selectedDeletion =
      !split &&
      (view
        .getLineChanges()
        ?.some(({ modifiedStartLineNumber, modifiedEndLineNumber }) => {
          if (modifiedEndLineNumber !== 0) return false;
          const lastLine = modified.getModel()?.getLineCount() ?? 0;
          return (
            Math.min(modifiedStartLineNumber + 1, lastLine) ===
            modified.getPosition()?.lineNumber
          );
        }) ??
        false);
    deletedZone.current = selectedDeletion;
    if (selectedDeletion && (onComment || (session && props.originContext)))
      setError(deletedLineHint);
    else setError(clearDeletedLineHint);
    setOriginError(clearDeletedLineHint);
    modified.focus();
  }
  return (
    <>
      <div className={editorToolbar}>
        <button
          className={editorAction}
          type="button"
          aria-label={tr("前の変更箇所", "Previous change")}
          disabled={navigationDisabled}
          onClick={() => step("previous")}
        >
          <ChevronUp size={15} />
        </button>
        <button
          className={editorAction}
          type="button"
          aria-label={tr("次の変更箇所", "Next change")}
          disabled={navigationDisabled}
          onClick={() => step("next")}
        >
          <ChevronDown size={15} />
        </button>
        <span>
          {count === undefined
            ? tr("比較中…", "Comparing…")
            : tr(`変更 ${count} か所`, `Changes: ${count}`)}
        </span>
        {modeChange && (
          <span>
            {tr("モード", "Mode")} {modeChange.before} → {modeChange.after}
          </span>
        )}
        {(missingBefore || missingAfter) && (
          <span>
            {tr("末尾改行なし", "No final newline")} ·{" "}
            {missingBefore && missingAfter
              ? tr("両方", "Both")
              : missingBefore
                ? tr("変更前", "Before")
                : tr("変更後", "After")}
          </span>
        )}
        <span className="gc-spacer flex-1" />
        {session && props.originContext && (
          <button
            className={editorAction}
            type="button"
            onClick={inspectOrigin}
          >
            <GitCommitHorizontal size={15} aria-hidden="true" />
            {originLabel}
          </button>
        )}
        {coverageTarget && (
          <button
            className={editorAction}
            type="button"
            aria-expanded={coverageOpen}
            aria-controls={coverageOpen ? coverageId : undefined}
            onClick={() =>
              setCoverageComparison(
                coverageOpen ? undefined : { before, after },
              )
            }
          >
            {coverageTitle}
          </button>
        )}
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
      {session && coverageTarget && coverageOpen && (
        <ReviewCoverage
          panelId={coverageId}
          session={session}
          path={path}
          target={coverageTarget}
          displayedSource={after}
          view={view}
        />
      )}
      {session && origin && (
        <LineOrigin
          key={origin.serial}
          session={session}
          selection={origin.request}
          close={() => {
            setOrigin(undefined);
            if (split && origin.request.side === "old")
              view.getOriginalEditor().focus();
            else view.getModifiedEditor().focus();
          }}
        />
      )}
      {(error || originError || (draft && onComment)) && (
        <div className="order-last">
          {originError && originError !== error && (
            <div role="alert" className={editorError}>
              {originError}
            </div>
          )}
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
              onClose={() => {
                setDraft(undefined);
                if (props.commentDraftStorage === "memory") {
                  const pane =
                    draft.side === "old"
                      ? view.getOriginalEditor()
                      : view.getModifiedEditor();
                  pane.focus();
                }
              }}
              setError={setError}
            />
          )}
        </div>
      )}
    </>
  );
}
