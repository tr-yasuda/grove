import { storeDraft } from "../../shared/reviewStorage.ts";
import { useCallback, useId, useLayoutEffect, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { editorAction } from "../editor/editorStyles.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import type { AddComment, Anchor } from "./selection.ts";

const CODE_PREVIEW_CHARS = 100;
function focusNote(node: HTMLTextAreaElement | null) {
  node?.focus();
}

type PendingComment = {
  draft: { anchor: Anchor; text: string };
  edited: boolean;
  storageError?: string;
  storedEdit: boolean;
  finish: (edited: boolean, error?: string) => void;
};
const pendingComments = new Map<string, PendingComment>();

export function readNote(
  key: string,
): { anchor: Anchor; text: string } | undefined {
  const pending = pendingComments.get(key);
  if (pending) return pending.draft;
  try {
    const savedNote = JSON.parse(localStorage.getItem(key) ?? "null");
    const savedAnchor = savedNote?.anchor;
    if (
      typeof savedNote?.text === "string" &&
      savedNote.text &&
      typeof savedAnchor?.code === "string" &&
      (savedAnchor.side === "old" || savedAnchor.side === "new") &&
      Number.isSafeInteger(savedAnchor.start) &&
      savedAnchor.start > 0 &&
      Number.isSafeInteger(savedAnchor.end) &&
      savedAnchor.end >= savedAnchor.start
    )
      return savedNote;
  } catch {
    /* Storage can be unavailable or contain an invalid draft. */
  }
}

export function CommentForm({
  noteKey,
  draft,
  onComment,
  onClose,
  setError,
}: {
  noteKey?: string;
  draft: Anchor;
  onComment: AddComment;
  onClose: () => void;
  setError: (error: string) => void;
}) {
  const practiceFieldId = useId();
  const fieldId = noteKey ? "gc-comment" : practiceFieldId;
  const [busy, setBusy] = useState(
    () => noteKey !== undefined && pendingComments.has(noteKey),
  );
  const [submitting, setSubmitting] = useState(false);
  const [emptyNote, setEmptyNote] = useState(false);
  const finish = useCallback(
    (edited: boolean, error?: string) => {
      setBusy(false);
      setSubmitting(false);
      if (error !== undefined) setError(error);
      else if (!edited) onClose();
    },
    [onClose, setError],
  );
  useLayoutEffect(() => {
    if (!noteKey) return;
    const pending = pendingComments.get(noteKey);
    if (!pending) return;
    pending.finish = finish;
    if (pending.storageError) setError(pending.storageError);
  }, [noteKey, finish, setError]);
  const [initialText] = useState(() =>
    noteKey ? (readNote(noteKey)?.text ?? "") : "",
  );
  function clearStoredNote(submittedNote?: string) {
    if (!noteKey) return;
    try {
      // Switching back while a request is pending may create a newer draft.
      if (
        submittedNote === undefined ||
        localStorage.getItem(noteKey) === submittedNote
      ) {
        localStorage.removeItem(noteKey);
        void window.grove?.flushDraftStorage?.();
      }
    } catch (err) {
      setError(String(err));
    }
  }
  function cancel() {
    clearStoredNote();
    onClose();
  }

  return (
    <form
      noValidate
      className="gc-note grid gap-[8px] border-0 border-t border-solid border-[#334339] bg-[#181d1b] px-[12px] py-[10px]"
      onSubmit={async (e) => {
        e.preventDefault();
        const rawText = String(new FormData(e.currentTarget).get("note") ?? "");
        const text = rawText.trim();
        if (!text) {
          setEmptyNote(true);
          return;
        }
        if (busy || (noteKey && pendingComments.has(noteKey))) return;
        const pending: PendingComment = {
          draft: { anchor: draft, text: rawText },
          edited: false,
          storedEdit: false,
          finish,
        };
        if (noteKey) pendingComments.set(noteKey, pending);
        setSubmitting(true);
        setBusy(true);
        setError("");
        try {
          await onComment(draft.side, draft.start, draft.end, draft.code, text);
          if (noteKey && !pending.storedEdit)
            clearStoredNote(JSON.stringify({ anchor: draft, text: rawText }));
          pending.finish(pending.edited);
        } catch (err) {
          pending.finish(pending.edited, String(err));
        } finally {
          if (noteKey) pendingComments.delete(noteKey);
        }
      }}
    >
      <label
        className="flex min-w-0 gap-[10px] whitespace-nowrap text-[#81d4ae]"
        htmlFor={fieldId}
      >
        {draft.side === "new" ? tr("変更後", "After") : tr("変更前", "Before")}{" "}
        · L{draft.start}
        {draft.end !== draft.start ? `–${draft.end}` : ""}{" "}
        <code className="truncate font-mono text-[12px] text-[#a4afa9]">
          {draft.code.slice(0, CODE_PREVIEW_CHARS)}
        </code>
      </label>
      <textarea
        className={`w-full ${noteKey ? "resize-y" : "resize-none"} rounded-[4px] border border-solid border-[#36463e] bg-[#121514] p-[8px] font-sans text-[13px] leading-normal text-[#e0ebe5] outline-grove-green`}
        id={fieldId}
        ref={focusNote}
        name="note"
        readOnly={submitting}
        defaultValue={initialText}
        aria-invalid={emptyNote || undefined}
        onChange={(e) => {
          if (emptyNote) setEmptyNote(false);
          if (!noteKey) return;
          const pending = pendingComments.get(noteKey);
          if (pending) {
            pending.draft = { anchor: draft, text: e.target.value };
            pending.edited = true;
          }
          try {
            storeDraft(
              noteKey,
              JSON.stringify({ anchor: draft, text: e.target.value }),
            );
            if (pending) {
              pending.storedEdit = true;
              delete pending.storageError;
            }
            void window.grove?.flushDraftStorage?.();
          } catch (err) {
            if (pending) pending.storageError = String(err);
            setError(String(err));
          }
        }}
        placeholder={tr("レビューコメントを入力…", "Leave a review comment…")}
        required
        rows={3}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (isCompositionKey(e.nativeEvent)) return;
          if (e.key === "Escape" && !busy) {
            e.preventDefault();
            cancel();
          }
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }
        }}
      />
      {emptyNote && (
        <div role="alert" className="text-[#ffaaa2]">
          {tr("コメントを入力してください。", "Enter a comment.")}
        </div>
      )}
      <div className="flex items-center justify-end gap-[5px]">
        <button
          className={editorAction}
          type="button"
          disabled={busy}
          onClick={cancel}
        >
          {tr("キャンセル", "Cancel")}
        </button>
        <button
          className="inline-flex h-[25px] rounded-[4px] bg-[#195e43] px-[11px] py-0 text-[#f1fff9] enabled:hover:bg-[#217051]"
          type="submit"
          disabled={busy}
        >
          {tr("コメントを追加", "Add comment")}
        </button>
      </div>
    </form>
  );
}
