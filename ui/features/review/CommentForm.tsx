import { storeDraft } from "../../shared/reviewStorage.ts";
import { useState } from "react";
import { tr } from "../../shared/ja.ts";
import { editorAction } from "../editor/editorStyles.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import type { AddComment, Anchor } from "./selection.ts";

const CODE_PREVIEW_CHARS = 100;
function focusNote(node: HTMLTextAreaElement | null) {
  node?.focus();
}

export function readNote(
  key: string,
): { anchor: Anchor; text: string } | undefined {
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
  noteKey: string;
  draft: Anchor;
  onComment: AddComment;
  onClose: () => void;
  setError: (error: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [initialText] = useState(() => readNote(noteKey)?.text ?? "");
  function clearNote(submittedNote?: string) {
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
    onClose();
  }

  return (
    <form
      className="gc-note grid gap-[8px] border-0 border-t border-solid border-[#334339] bg-[#181d1b] px-[12px] py-[10px]"
      onSubmit={async (e) => {
        e.preventDefault();
        const rawText = String(new FormData(e.currentTarget).get("note") ?? "");
        const text = rawText.trim();
        if (!text) return;
        if (busy) return;
        setBusy(true);
        setError("");
        try {
          await onComment(draft.side, draft.start, draft.end, draft.code, text);
          clearNote(JSON.stringify({ anchor: draft, text: rawText }));
        } catch (err) {
          setError(String(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <label
        className="flex min-w-0 gap-[10px] whitespace-nowrap text-[#81d4ae]"
        htmlFor="gc-comment"
      >
        {draft.side === "new" ? tr("変更後", "After") : tr("変更前", "Before")}{" "}
        · L{draft.start}
        {draft.end !== draft.start ? `–${draft.end}` : ""}{" "}
        <code className="truncate font-mono text-[12px] text-[#a4afa9]">
          {draft.code.slice(0, CODE_PREVIEW_CHARS)}
        </code>
      </label>
      <textarea
        className="w-full resize-y rounded-[4px] border border-solid border-[#36463e] bg-[#121514] p-[8px] font-sans text-[13px] leading-normal text-[#e0ebe5] outline-grove-green"
        id="gc-comment"
        ref={focusNote}
        name="note"
        readOnly={busy}
        defaultValue={initialText}
        onChange={(e) => {
          try {
            storeDraft(
              noteKey,
              JSON.stringify({ anchor: draft, text: e.target.value }),
            );
            void window.grove?.flushDraftStorage?.();
          } catch (err) {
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
            clearNote();
          }
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }
        }}
      />
      <div className="flex items-center justify-end gap-[5px]">
        <button
          className={editorAction}
          type="button"
          disabled={busy}
          onClick={() => clearNote()}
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
