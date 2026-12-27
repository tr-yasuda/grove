import { useLayoutEffect, useRef, useState } from "react";
import { BookmarkFilled, Pencil, RemoveBookmark } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import type { LineBookmark } from "./lineBookmarks.ts";

export function LineBookmarkItem({
  bookmark,
  missing,
  open,
  rename,
  remove,
  focusList,
}: {
  bookmark: LineBookmark;
  missing?: boolean;
  open: () => void;
  rename: (name: string) => Promise<void>;
  remove: () => Promise<void>;
  focusList?: () => void;
}) {
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const restoreEditFocus = useRef(false);
  const nameForm = useRef<HTMLDivElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const editingName = draft !== undefined;
  const position = `${bookmark.path}:${bookmark.anchor.line}`;
  const label = bookmark.name ? `${bookmark.name} · ${position}` : position;
  const missingLabel = tr("ファイル一覧にありません", "Missing from file list");

  useLayoutEffect(() => {
    if (editingName) nameInput.current?.focus();
    else if (restoreEditFocus.current) {
      restoreEditFocus.current = false;
      editButton.current?.focus();
    }
  }, [editingName]);

  function closeName() {
    restoreEditFocus.current = !!nameForm.current?.contains(
      document.activeElement,
    );
    setDraft(undefined);
  }

  async function saveName() {
    if (draft === undefined || saving) return;
    setSaving(true);
    setFailure(false);
    try {
      await rename(draft.trim());
      closeName();
    } catch {
      setFailure(true);
    } finally {
      setSaving(false);
    }
  }

  async function removeItem(button: HTMLButtonElement) {
    if (saving) return;
    setSaving(true);
    setFailure(false);
    try {
      await remove();
      if (button === document.activeElement) focusList?.();
    } catch {
      setFailure(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <li className="min-w-0">
      {draft === undefined ? (
        <div className="flex min-w-0 items-center">
          <button
            type="button"
            className="min-w-0 flex-1 font-mono text-[12px] leading-tight disabled:text-[var(--dim)] disabled:opacity-100"
            title={missing ? `${label} · ${missingLabel}` : label}
            aria-label={missing ? `${label} · ${missingLabel}` : label}
            disabled={missing}
            onClick={open}
          >
            <BookmarkFilled aria-hidden="true" />
            <span className="grid min-w-0">
              {bookmark.name && (
                <span className="truncate">{bookmark.name}</span>
              )}
              <span className="flex min-w-0">
                <span className="min-w-0 truncate">{bookmark.path}</span>
                <span className="shrink-0">:{bookmark.anchor.line}</span>
              </span>
              {missing && <small className="truncate">{missingLabel}</small>}
            </span>
          </button>
          <button
            type="button"
            aria-label={`${tr("行ブックマークの名前を変更", "Rename line bookmark")} · ${label}`}
            title={tr("名前を変更", "Rename")}
            ref={editButton}
            aria-disabled={saving || undefined}
            onClick={() => {
              if (saving) return;
              setFailure(false);
              setDraft(bookmark.name ?? "");
            }}
          >
            <Pencil aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={`${tr("行ブックマークを解除", "Remove line bookmark")} · ${label}`}
            title={tr("行ブックマークを解除", "Remove line bookmark")}
            aria-disabled={saving || undefined}
            onClick={(event) => void removeItem(event.currentTarget)}
          >
            <RemoveBookmark aria-hidden="true" />
          </button>
        </div>
      ) : (
        <div className="flex min-w-0 flex-wrap items-center" ref={nameForm}>
          <input
            ref={nameInput}
            className="min-w-12 flex-1 text-xs"
            aria-label={tr("ブックマーク名", "Bookmark name")}
            value={draft}
            readOnly={saving}
            onChange={(event) => setDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (saving || isCompositionKey(event.nativeEvent)) return;
              if (event.key === "Enter") {
                event.preventDefault();
                void saveName();
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setFailure(false);
                closeName();
              }
            }}
          />
          <button
            type="button"
            aria-disabled={saving || undefined}
            onClick={() => void saveName()}
          >
            {tr("保存", "Save")}
          </button>
          <button
            type="button"
            aria-disabled={saving || undefined}
            onClick={() => {
              if (saving) return;
              setFailure(false);
              closeName();
            }}
          >
            {tr("取消", "Cancel")}
          </button>
        </div>
      )}
      {failure && (
        <p role="alert" className="m-0 px-2 py-1 text-xs text-amber-300">
          {tr(
            "行ブックマークを保存できませんでした。もう一度操作してください。",
            "Couldn't save the line bookmark. Try again.",
          )}
        </p>
      )}
    </li>
  );
}
