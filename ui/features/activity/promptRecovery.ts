import { readPreference } from "../../shared/preferenceStorage.ts";
import {
  PROMPT_COPY_PREFIX,
  setItemProtectingDrafts,
} from "../../shared/promptCopyStorage.ts";

export type SavedPrompt = {
  text: string;
  revision: number;
  legacyHash: string | null;
  submissionId?: string;
};

export async function legacyPromptHash(text: string | null) {
  if (text === null) return null;
  const contents = new TextEncoder().encode(JSON.stringify(text));
  const fingerprint = await crypto.subtle.digest("SHA-256", contents);
  return Array.from(new Uint8Array(fingerprint), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function decodePrompt(value: unknown): SavedPrompt | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("text" in value && typeof value.text === "string") ||
    !("revision" in value && typeof value.revision === "number") ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 1 ||
    !(
      "legacyHash" in value &&
      (typeof value.legacyHash === "string" || value.legacyHash === null)
    )
  )
    return;
  return {
    text: value.text,
    revision: value.revision,
    legacyHash: value.legacyHash,
    ...("submissionId" in value &&
      typeof value.submissionId === "string" && {
        submissionId: value.submissionId,
      }),
  };
}

export function readPromptCopy(key: string) {
  return decodePrompt(readPreference(PROMPT_COPY_PREFIX + key));
}

export function savePromptCopy(
  key: string,
  prompt: SavedPrompt,
  confirmed = false,
) {
  try {
    setItemProtectingDrafts(
      PROMPT_COPY_PREFIX + key,
      JSON.stringify({ ...prompt, confirmed: confirmed ? 1 : 0 }),
    );
  } catch {
    // A full localStorage must not prevent an IndexedDB write.
    return;
  }
  // The renderer cache cannot confirm this copy survived a process crash.
  void window.grove?.flushDraftStorage?.().catch(() => {});
}

export function confirmPromptCopy(key: string, saved: SavedPrompt) {
  const copy = readPromptCopy(key);
  if (!copy) return;
  if (
    copy.revision < saved.revision ||
    (copy.revision === saved.revision &&
      copy.text === saved.text &&
      copy.legacyHash === saved.legacyHash &&
      copy.submissionId === saved.submissionId)
  )
    try {
      localStorage.setItem(
        PROMPT_COPY_PREFIX + key,
        JSON.stringify({ ...copy, confirmed: 1 }),
      );
    } catch {
      // Until this flag is recorded, the copy remains protected from eviction.
    }
}

const PROMPTS = "prompts";
const SCHEMA_VERSION = 1;

// IndexedDB serializes writes to an object store. Separate databases keep
// another session's reads and writes independent of that queue.
function openPromptDatabase(key: string) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(
      "grove-prompt-recovery." + key,
      SCHEMA_VERSION,
    );
    request.onupgradeneeded = () => request.result.createObjectStore(PROMPTS);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

export async function recoverPrompt(
  key: string,
): Promise<SavedPrompt | undefined> {
  const promptDatabase = await openPromptDatabase(key);
  try {
    return await new Promise((resolve, reject) => {
      const request = promptDatabase
        .transaction(PROMPTS)
        .objectStore(PROMPTS)
        .get(key);
      request.onsuccess = () => resolve(decodePrompt(request.result));
      request.onerror = () => reject(request.error);
    });
  } finally {
    promptDatabase.close();
  }
}

async function writePrompt(key: string, draft: SavedPrompt) {
  const promptDatabase = await openPromptDatabase(key);
  try {
    await new Promise<void>((resolve, reject) => {
      const write = promptDatabase.transaction(PROMPTS, "readwrite", {
        durability: "strict",
      });
      write.objectStore(PROMPTS).put(draft, key);
      write.oncomplete = () => resolve();
      write.onabort = () => reject(write.error);
    });
  } finally {
    promptDatabase.close();
  }
}

type PromptWrite = {
  draft: SavedPrompt;
  result: Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
};
const writesBySession = new Map<string, PromptWrite[]>();

async function saveQueuedPrompts(key: string, queue: PromptWrite[]) {
  let next: PromptWrite | undefined;
  while ((next = queue.shift())) {
    try {
      await writePrompt(key, next.draft);
      next.resolve();
    } catch (error) {
      next.reject(error);
    }
  }
  writesBySession.delete(key);
}

export function savePrompt(key: string, draft: SavedPrompt): Promise<void> {
  const pending = writesBySession.get(key);
  const latest = pending?.at(-1);
  // A submission can reach the backend only after its own attempt record commits.
  // Ordinary edits can share a commit while they are still waiting to start.
  if (latest && !latest.draft.submissionId && !draft.submissionId) {
    latest.draft = draft;
    return latest.result;
  }

  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const result = new Promise<void>((onSuccess, onFailure) => {
    resolve = onSuccess;
    reject = onFailure;
  });
  const write = { draft, result, resolve, reject };
  if (pending) pending.push(write);
  else {
    const queue = [write];
    writesBySession.set(key, queue);
    void saveQueuedPrompts(key, queue);
  }
  return result;
}
