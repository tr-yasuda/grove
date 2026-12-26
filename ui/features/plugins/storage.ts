import { registry } from "./installation.ts";

const LEGACY_KEY = "grove.plugins";
const STORE = "registry";
const KEY = "installed";

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("grove-plugins", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function loadRegistry() {
  const db = await openDatabase();
  const stored = await new Promise<unknown>((resolve, reject) => {
    const request = db.transaction(STORE).objectStore(STORE).get(KEY);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).finally(() => db.close());
  const raw = stored === undefined ? localStorage.getItem(LEGACY_KEY) : stored;
  if (raw !== null && typeof raw !== "string") throw Error("Invalid registry");
  const entries = registry.parse(JSON.parse(raw ?? "[]"));
  if (stored === undefined && raw !== null) await saveRegistry(null, raw);
  // A crash can leave both copies after the IndexedDB commit.
  if (raw !== null && localStorage.getItem(LEGACY_KEY) === raw) {
    localStorage.removeItem(LEGACY_KEY);
    // Flush the removal before a later edit makes the two copies differ.
    await window.grove?.flushDraftStorage?.();
  }
  return { raw, entries };
}

export async function saveRegistry(expected: string | null, data: string) {
  const db = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite", { durability: "strict" });
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? Error("Plugin registry changed"));
    const store = tx.objectStore(STORE);
    const current = store.get(KEY);
    current.onsuccess = () => {
      if (current.result !== (expected ?? undefined)) {
        tx.abort();
        return;
      }
      store.put(data, KEY);
    };
  }).finally(() => db.close());
}
