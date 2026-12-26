import { useState } from "react";
import { z } from "zod";
import type { GitHubPull } from "../../../src/modules/github/read.ts";
import { tr } from "../../shared/ja.ts";
import { useGitHubDraft } from "./useGitHubDraft.ts";
import { editorAction } from "../editor/editorStyles.ts";
import type { Confirmation } from "./confirmation.ts";
import type { GitHubDiffSelection } from "./diff.ts";

const side = z.enum(["LEFT", "RIGHT"]);
const mergeMethod = z.enum(["merge", "squash", "rebase"]);
const reviewEvent = z.enum(["COMMENT", "APPROVE", "REQUEST_CHANGES"]);
const reviewDraftSchema = z.object({
  baseSha: z.string().optional(),
  headSha: z.string().optional(),
  event: reviewEvent,
  body: z.string(),
  notes: z.array(
    z.object({
      key: z.string(),
      baseSha: z.string(),
      headSha: z.string(),
      queued: z.boolean(),
      comment: z.object({
        path: z.string(),
        side,
        line: z.int().positive(),
        startSide: side.optional(),
        startLine: z.int().positive().optional(),
        excerpt: z.string(),
        body: z.string(),
      }),
    }),
  ),
});
type ReviewDraft = z.infer<typeof reviewDraftSchema>;

const emptyDraft: ReviewDraft = { event: "COMMENT", body: "", notes: [] };
const inputStyle =
  "w-full min-w-0 rounded border border-grove-line bg-[#121514] p-2 outline-grove-green disabled:opacity-55";

type Props = {
  pull: GitHubPull;
  selection: GitHubDiffSelection | undefined;
  confirm: (request: Confirmation) => void;
  disabled: boolean;
  sessionId?: string;
  mergeBlock?: string;
};

export function GitHubPullOperations({ sessionId, ...props }: Props) {
  const scope = JSON.stringify([sessionId, props.pull.url]);
  const reviewKey = `draft-github-review:${scope}`;
  const rereviewKey = `draft-github-rereview:${scope}`;
  const mergeKey = JSON.stringify([
    scope,
    props.pull.baseSha,
    props.pull.headSha,
  ]);
  return (
    <section
      aria-label={tr("PR の操作", "PR actions")}
      className="grid min-w-0 gap-3"
    >
      <GitHubReviewForm key={reviewKey} draftKey={reviewKey} {...props} />
      <GitHubRereviewForm key={rereviewKey} draftKey={rereviewKey} {...props} />
      <GitHubMergeForm key={mergeKey} {...props} />
    </section>
  );
}

function selectionLabel(selection: GitHubDiffSelection) {
  const range =
    selection.startLine === undefined
      ? `${selection.line}`
      : `${selection.startLine}–${selection.line}`;
  const diffSide =
    selection.side === "LEFT" ? tr("変更前", "Before") : tr("変更後", "After");
  return `${selection.path}:${range} (${diffSide})`;
}

function GitHubReviewForm({
  draftKey,
  pull,
  selection,
  confirm,
  disabled,
}: Omit<Props, "sessionId"> & {
  draftKey: string;
}) {
  const {
    value: draft,
    save: persistReview,
    clearSubmitted,
    draftVersion,
  } = useGitHubDraft(draftKey, reviewDraftSchema, emptyDraft);
  const eventLabels = {
    COMMENT: tr("コメント", "Comment"),
    APPROVE: tr("承認", "Approve"),
    REQUEST_CHANGES: tr("変更を要求", "Request changes"),
  };
  const version = {
    number: pull.number,
    baseSha: pull.baseSha,
    headSha: pull.headSha,
  };
  const staleReview =
    (draft.event !== "COMMENT" || draft.body !== "") &&
    (draft.baseSha !== pull.baseSha || draft.headSha !== pull.headSha);
  function saveDraft(next: ReviewDraft) {
    persistReview(
      staleReview
        ? next
        : { ...next, baseSha: pull.baseSha, headSha: pull.headSha },
    );
  }
  const selectionKey = JSON.stringify([version, selection]);
  const activeNote = draft.notes.find((note) => note.key === selectionKey);
  const staleNotes = draft.notes.some(
    (note) => note.baseSha !== pull.baseSha || note.headSha !== pull.headSha,
  );
  const unqueuedNotes = draft.notes.some(
    (note) => !note.queued && note.comment.body.trim(),
  );
  const canReview =
    !disabled &&
    pull.state === "open" &&
    !staleReview &&
    !staleNotes &&
    !unqueuedNotes &&
    (draft.event === "APPROVE" || Boolean(draft.body.trim()));

  function editLineComment(anchor: GitHubDiffSelection, body: string) {
    const notes = draft.notes.filter((note) => note.key !== selectionKey);
    if (body) {
      notes.push({
        key: selectionKey,
        baseSha: pull.baseSha,
        headSha: pull.headSha,
        queued: false,
        comment: { ...anchor, body },
      });
    }
    saveDraft({ ...draft, notes });
  }

  function confirmReview() {
    if (!canReview) return;
    const comments = draft.notes
      .filter((note) => note.queued)
      .map(({ comment }) => comment);
    const body = draft.body;
    const details = [
      eventLabels[draft.event],
      body,
      ...comments.map(
        (comment) =>
          `${selectionLabel(comment)}\n${comment.excerpt}\n\n${comment.body}`,
      ),
    ]
      .filter(Boolean)
      .join("\n\n");

    confirm({
      title: tr("GitHub レビューを送信", "Submit GitHub review"),
      details,
      action: {
        kind: "review",
        ...version,
        event: draft.event,
        body,
        comments,
      },
      draftVersion,
      onSuccess: clearSubmitted,
    });
  }

  return (
    <form
      aria-label={tr("GitHub レビュー", "GitHub review")}
      className="grid min-w-0 gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        confirmReview();
      }}
    >
      {staleReview && (
        <div className="grid gap-1">
          <p>
            {tr(
              "レビュー種別と本文は以前の版の下書きです。新しい差分を確認してください。",
              "The review type and body are from an earlier revision. Check the new diff.",
            )}
          </p>
          <button
            type="button"
            disabled={disabled}
            onClick={() =>
              persistReview({
                ...draft,
                baseSha: pull.baseSha,
                headSha: pull.headSha,
              })
            }
          >
            {tr(
              "新しい差分を確認し、この版に下書きを適用",
              "I checked the new diff. Apply the draft to this revision",
            )}
          </button>
        </div>
      )}
      <label className="grid gap-1">
        {tr("レビュー種別", "Review type")}
        <select
          className={`${inputStyle} max-w-full`}
          value={draft.event}
          disabled={disabled}
          onChange={(event) => {
            const selectedEvent = reviewEvent.safeParse(event.target.value);
            if (selectedEvent.success)
              saveDraft({ ...draft, event: selectedEvent.data });
          }}
        >
          <option value="COMMENT">{eventLabels.COMMENT}</option>
          <option value="APPROVE">{eventLabels.APPROVE}</option>
          <option value="REQUEST_CHANGES">{eventLabels.REQUEST_CHANGES}</option>
        </select>
      </label>
      <label className="grid gap-1">
        {tr("レビュー本文", "Review body")}
        <textarea
          className={inputStyle}
          rows={3}
          required={draft.event !== "APPROVE"}
          value={draft.body}
          disabled={disabled}
          onChange={(event) =>
            saveDraft({ ...draft, body: event.target.value })
          }
        />
      </label>
      {selection && (
        <>
          <div className="wrap-anywhere text-grove-dim">
            {selectionLabel(selection)}
          </div>
          <label className="grid gap-1">
            {tr("行コメント", "Line comment")}
            <textarea
              className={inputStyle}
              rows={2}
              value={activeNote?.comment.body ?? ""}
              disabled={disabled}
              onChange={(event) =>
                editLineComment(selection, event.target.value)
              }
            />
          </label>
          <button
            type="button"
            className={editorAction}
            disabled={
              disabled || activeNote?.queued || !activeNote?.comment.body.trim()
            }
            onClick={() =>
              saveDraft({
                ...draft,
                notes: draft.notes.map((note) =>
                  note.key === selectionKey ? { ...note, queued: true } : note,
                ),
              })
            }
          >
            {tr("行コメントを下書きに追加", "Add line comment to review draft")}
          </button>
        </>
      )}
      {staleNotes && (
        <output className="text-[#ffcf8b]">
          {tr(
            "前の版の行コメントが残っています。内容を引き継ぐ場合は、現在の差分の行を選んで書き直してください。元の下書きを削除するとレビューを送れます。",
            "Line comments for an earlier revision remain. To keep a comment, select its line in the current diff and rewrite it there. Remove the earlier drafts before submitting the review.",
          )}
        </output>
      )}
      {draft.notes.length > 0 && (
        <ul
          aria-label={tr("行コメントの下書き", "Line comment drafts")}
          className="m-0 grid min-w-0 list-none gap-2 p-0"
        >
          {draft.notes.map((note) => (
            <li
              key={note.key}
              className="grid min-w-0 gap-1 rounded border border-grove-line p-2"
            >
              <div className="wrap-anywhere">
                {selectionLabel(note.comment)}
              </div>
              {!note.queued && (
                <span>
                  {tr("レビューに未追加", "Pending addition to review")}
                </span>
              )}
              {(note.baseSha !== pull.baseSha ||
                note.headSha !== pull.headSha) && (
                <>
                  <span>{tr("前の版", "Earlier revision")}</span>
                  <pre className="whitespace-pre-wrap wrap-anywhere">
                    <code>{note.comment.excerpt}</code>
                  </pre>
                </>
              )}
              <p className="whitespace-pre-wrap wrap-anywhere">
                {note.comment.body}
              </p>
              <button
                type="button"
                className={editorAction}
                disabled={disabled}
                aria-label={`${tr("下書きを削除", "Remove draft")} ${selectionLabel(note.comment)}`}
                onClick={() =>
                  saveDraft({
                    ...draft,
                    notes: draft.notes.filter(
                      (entry) => entry.key !== note.key,
                    ),
                  })
                }
              >
                {tr("削除", "Remove")}
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="submit" className={editorAction} disabled={!canReview}>
        {tr("レビューを確認", "Review before submitting")}
      </button>
    </form>
  );
}

function GitHubRereviewForm({
  draftKey,
  pull,
  confirm,
  disabled,
}: Pick<Props, "pull" | "confirm" | "disabled"> & {
  draftKey: string;
}) {
  const {
    value: reviewerText,
    save,
    clearSubmitted,
    draftVersion,
  } = useGitHubDraft(draftKey, z.string(), "");
  const reviewersByLogin = new Map<string, string>();
  for (const token of reviewerText.split(/[\s,]+/)) {
    const login = token.replace(/^@/, "");
    if (login) reviewersByLogin.set(login.toLowerCase(), login);
  }
  const reviewers = Array.from(reviewersByLogin.values());
  const canRequest =
    !disabled && pull.state === "open" && !pull.draft && reviewers.length > 0;
  return (
    <form
      aria-label={tr("レビュー再依頼", "Request another review")}
      className="grid min-w-0 gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canRequest) return;
        confirm({
          title: tr(
            "GitHub でレビューを再依頼",
            "Request another GitHub review",
          ),
          details: reviewers.map((reviewer) => `@${reviewer}`).join(", "),
          action: {
            kind: "rereview",
            number: pull.number,
            baseSha: pull.baseSha,
            headSha: pull.headSha,
            reviewers,
          },
          draftVersion,
          onSuccess: clearSubmitted,
        });
      }}
    >
      <label className="grid gap-1">
        {tr("レビュアーのユーザー名", "Reviewer usernames")}
        <input
          className={inputStyle}
          value={reviewerText}
          placeholder={tr(
            "複数の場合はカンマで区切る",
            "Separate usernames with commas",
          )}
          autoComplete="off"
          disabled={disabled || pull.state !== "open"}
          onChange={(event) => save(event.target.value)}
        />
      </label>
      <button type="submit" className={editorAction} disabled={!canRequest}>
        {tr("レビュー再依頼を確認", "Confirm review request")}
      </button>
    </form>
  );
}

function GitHubMergeForm({
  pull,
  mergeBlock,
  confirm,
  disabled,
}: Pick<Props, "pull" | "confirm" | "disabled" | "mergeBlock">) {
  const [method, setMethod] = useState<z.infer<typeof mergeMethod>>();
  const canMerge =
    !mergeBlock &&
    !disabled &&
    pull.state === "open" &&
    !pull.draft &&
    pull.reviewDecision === "APPROVED" &&
    pull.mergeable === "MERGEABLE";
  const version = {
    number: pull.number,
    baseSha: pull.baseSha,
    headSha: pull.headSha,
    baseRef: pull.baseRef,
    headRef: pull.headRef,
  };
  const branches = `${pull.headRef} → ${pull.baseRef}`;
  const readyDetails = tr(
    "Draft を解除し、PR をレビューできる状態にします。",
    "Mark this draft PR as ready for review.",
  );
  const readyLabel = tr("レビュー可能にする", "Ready for review");
  const methodLabels = {
    merge: tr("マージコミットを作成", "Create a merge commit"),
    squash: tr("スカッシュしてマージ", "Squash and merge"),
    rebase: tr("リベースしてマージ", "Rebase and merge"),
  };
  return (
    <form
      aria-label={tr("PR をマージ", "Merge PR")}
      className="grid min-w-0 gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canMerge || !method) return;
        confirm({
          title: tr("GitHub で PR をマージ", "Merge PR on GitHub"),
          details: `${methodLabels[method]}
${branches}`,
          action: {
            kind: "merge",
            ...version,
            method,
          },
        });
      }}
    >
      <p className="text-grove-dim">
        {tr(
          "マージには同じリポジトリの PR と作業先のブランチ・HEAD の一致、承認、競合なし、1〜99 件の検査の全件成功が必要です。",
          "Merging requires a same-repository PR matching the local branch and HEAD, approval, no conflicts and 1–99 successful checks with none skipped or failing.",
        )}
      </p>
      {mergeBlock && !pull.draft && (
        <p className="m-0 break-words">{mergeBlock}</p>
      )}
      <label className="grid gap-1">
        {tr("マージ方式", "Merge method")}
        <select
          className={`${inputStyle} max-w-full`}
          value={method ?? ""}
          disabled={!canMerge}
          onChange={(event) =>
            setMethod(mergeMethod.safeParse(event.target.value).data)
          }
        >
          <option value="">{tr("方式を選択", "Choose a merge method")}</option>
          <option value="merge">{methodLabels.merge}</option>
          <option value="squash">{methodLabels.squash}</option>
          <option value="rebase">{methodLabels.rebase}</option>
        </select>
      </label>
      {pull.draft && pull.state === "open" && (
        <div className="grid min-w-0 gap-1">
          <p className="m-0 text-grove-dim">
            {tr(
              "Draft PR をマージするにはレビュー可能な状態にしてください。",
              "Mark the draft PR ready for review before merging.",
            )}
          </p>
          <button
            type="button"
            className={editorAction}
            disabled={disabled}
            onClick={() =>
              confirm({
                title: tr(
                  "GitHub で PR をレビュー可能にする",
                  "Mark PR ready for review on GitHub",
                ),
                details: `${readyDetails}
${branches}`,
                action: { kind: "ready", ...version },
              })
            }
          >
            {readyLabel}
          </button>
        </div>
      )}
      <button
        type="submit"
        className={editorAction}
        disabled={!canMerge || !method}
      >
        {tr("マージを確認", "Confirm merge")}
      </button>
    </form>
  );
}
