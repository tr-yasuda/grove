const DATABASE = "grove-file-bookmarks";
const STORE = "sessions";

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

type BookmarkChange = { path: string; add: boolean };

export async function sessionBookmarks(
  session: string,
  change?: BookmarkChange,
) {
  const db = await openDatabase();
  return new Promise<string[]>((resolve, reject) => {
    const tx = change
      ? db.transaction(STORE, "readwrite", { durability: "strict" })
      : db.transaction(STORE);
    let paths: string[] = [];
    tx.oncomplete = () => resolve(paths);
    tx.onabort = () =>
      reject(tx.error ?? new Error("Bookmark transaction aborted"));
    const store = tx.objectStore(STORE);
    const request = store.get(session);
    request.onsuccess = () => {
      const stored: unknown = request.result ?? [];
      if (
        !Array.isArray(stored) ||
        !stored.every((path): path is string => typeof path === "string")
      ) {
        tx.abort();
        return;
      }
      paths = stored;
      if (!change) return;
      paths = paths.filter((path) => path !== change.path);
      if (change.add) paths.push(change.path);
      if (paths.length) store.put(paths.sort(), session);
      else store.delete(session);
    };
  }).finally(() => db.close());
}
