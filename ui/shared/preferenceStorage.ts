import { setItemProtectingDrafts } from "./promptCopyStorage.ts";
import {
  RECENT_FILES_KEY,
  storeDraft,
  storeWithRecentFilesEviction,
} from "./reviewStorage.ts";
import { tr } from "./ja.ts";

const failed = new Set<string>();

export function readPreference(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return undefined;
  }
}

function warnFailure(key: string) {
  // A quota error must not unmount Monaco and discard other open work.
  if (failed.has(key)) return;
  failed.add(key);
  window.alert(
    tr(
      "空き容量または権限の問題で、設定や依頼の下書きを保存できません。画面を離れる前に入力内容をコピーしてください。",
      "Couldn't save settings or your prompt. Check storage space and permissions. Copy your text before leaving this view.",
    ),
  );
}

export function writePreference(
  key: string,
  value: unknown,
  { preserveReviewRecords = false } = {},
): boolean {
  try {
    const serialized = JSON.stringify(value);
    if (localStorage.getItem(key) !== serialized) {
      const planningDraft = key.startsWith("grove.plan.draft.");
      if (key === RECENT_FILES_KEY) setItemProtectingDrafts(key, serialized);
      else if (key.startsWith("draft") && !preserveReviewRecords)
        storeDraft(key, serialized);
      else storeWithRecentFilesEviction(key, serialized);
      // Chromium batches localStorage writes. Ask Electron to flush
      // draft changes and the selection needed to reopen them.
      if (
        key.startsWith("draft") ||
        planningDraft ||
        key === "current" ||
        key === "selected" ||
        key === "editing" ||
        key === RECENT_FILES_KEY
      )
        void window.grove?.flushDraftStorage?.().catch(() => {
          if (key !== RECENT_FILES_KEY) warnFailure(key);
        });
    }

    failed.delete(key);
    return true;
  } catch {
    if (key !== RECENT_FILES_KEY && !preserveReviewRecords) warnFailure(key);
    return false;
  }
}
