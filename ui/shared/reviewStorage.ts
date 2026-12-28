import {
  ProtectedPromptCopyQuotaError,
  setItemProtectingDrafts,
  storageQuotaExceeded,
} from "./promptCopyStorage.ts";
export const RECENT_FILES_KEY = "grove.recentFiles";

// Viewed files and review points share a budget. Count keys and serialized
// values in UTF-16 bytes, including all session and comparison identifiers.
export const REVIEW_BYTES = 512 * 1024;
export const REVIEW_RECORDS = 32;
type RecordSize = { key: string; bytes: number; updated: number };

function reviewKey(key: string) {
  return key.startsWith("grove.viewed.") || key.startsWith("grove.lastReview.");
}
function decode(raw: string) {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      "updated" in parsed &&
      typeof parsed.updated === "number" &&
      Number.isSafeInteger(parsed.updated) &&
      "value" in parsed
    )
      return { updated: parsed.updated, value: parsed.value };
    // Legacy arrays and revision strings have no update time.
    return { updated: 0, value: parsed };
  } catch {
    return { updated: 0, value: undefined };
  }
}

export function readReview(key: string): unknown {
  try {
    return decode(localStorage.getItem(key) ?? "null").value;
  } catch {
    return undefined;
  }
}

export function readReviewPoint(session: string) {
  const value = readReview("grove.lastReview." + session);
  return typeof value === "string" &&
    /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)
    ? value
    : "";
}

function records() {
  const rows: RecordSize[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !reviewKey(key)) continue;
    const raw = localStorage.getItem(key) ?? "";
    const bytes = 2 * (key.length + raw.length);
    rows.push({
      key,
      bytes,
      updated: bytes > REVIEW_BYTES ? 0 : decode(raw).updated,
    });
  }
  return rows.sort((a, b) => a.updated - b.updated);
}

// Input is oldest first. A single oversized record must not evict the rest.
export function expiredReviews(
  rows: RecordSize[],
  maxRecords = REVIEW_RECORDS,
  maxBytes = REVIEW_BYTES,
) {
  const expired: string[] = [];
  let bytes = 0;
  let count = 0;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (count >= maxRecords || bytes + row.bytes > maxBytes)
      expired.push(row.key);
    else {
      bytes += row.bytes;
      count++;
    }
  }
  return expired;
}

const listeners = new Set<() => void>();
export function subscribeReviewPoints(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function notifyPoint(key: string) {
  if (key.startsWith("grove.lastReview."))
    for (const listener of listeners) listener();
}
function removeReview(key: string) {
  localStorage.removeItem(key);
  notifyPoint(key);
}

export function pruneReviews() {
  try {
    for (const key of expiredReviews(records())) removeReview(key);
  } catch {
    // A denied storage permission must not block startup.
  }
}

export function writeReview(key: string, value: unknown): boolean {
  if (!reviewKey(key)) return false;
  try {
    if (Array.isArray(value) && !value.length) {
      removeReview(key);
      return true;
    }
    const rows = records().filter((row) => row.key !== key);
    const updated = Math.max(Date.now(), (rows.at(-1)?.updated ?? 0) + 1);
    const raw = JSON.stringify({ updated, value });
    const bytes = 2 * (key.length + raw.length);
    if (bytes > REVIEW_BYTES) {
      if (key.startsWith("grove.viewed.")) removeReview(key);
      return false;
    }
    storeWithRecentFilesEviction(key, raw);
  } catch (error) {
    if (error instanceof ProtectedPromptCopyQuotaError) return false;
    // An old mark can falsely indicate that a file was reviewed. A previous
    // completed checkpoint, by contrast, is still a valid comparison base.
    if (key.startsWith("grove.viewed.")) {
      try {
        removeReview(key);
      } catch {
        /* Storage is unavailable. */
      }
    }
    return false;
  }
  notifyPoint(key);
  pruneReviews();
  return true;
}

export function storeWithRecentFilesEviction(key: string, raw: string) {
  try {
    setItemProtectingDrafts(key, raw);
  } catch (error) {
    if (
      !storageQuotaExceeded(error) ||
      localStorage.getItem(RECENT_FILES_KEY) === null
    )
      throw error;
    localStorage.removeItem(RECENT_FILES_KEY);
    localStorage.setItem(key, raw);
  }
}

// Review progress is disposable when files opened recently cannot free enough space.
export function storeDraft(key: string, raw: string) {
  let candidates: RecordSize[] | undefined;
  for (;;) {
    try {
      storeWithRecentFilesEviction(key, raw);
      return;
    } catch (error) {
      if (!storageQuotaExceeded(error)) throw error;
      candidates ??= records();
      const oldest = candidates.shift();
      if (!oldest) throw error;
      removeReview(oldest.key);
    }
  }
}
