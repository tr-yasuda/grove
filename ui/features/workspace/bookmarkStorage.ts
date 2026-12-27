const DATABASE = "grove-file-bookmarks";
const STORE = "sessions";

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(Error("Bookmark database is blocked"));
    };
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
}

export async function storedBookmarks<T>(
  key: IDBValidKey,
  isBookmark: (value: unknown) => value is T,
  update?: (bookmarks: T[]) => T[],
) {
  const db = await openDatabase();
  return new Promise<T[]>((resolve, reject) => {
    const tx = update
      ? db.transaction(STORE, "readwrite", { durability: "strict" })
      : db.transaction(STORE);
    let bookmarks: T[] = [];
    tx.oncomplete = () => resolve(bookmarks);
    tx.onabort = () =>
      reject(tx.error ?? new Error("Bookmark transaction aborted"));
    const store = tx.objectStore(STORE);
    const request = store.get(key);
    request.onsuccess = () => {
      const stored: unknown = request.result ?? [];
      if (!Array.isArray(stored) || !stored.every(isBookmark)) {
        tx.abort();
        return;
      }
      bookmarks = stored;
      if (!update) return;
      bookmarks = update(bookmarks);
      if (bookmarks.length) store.put(bookmarks, key);
      else store.delete(key);
    };
  }).finally(() => db.close());
}

export function sessionBookmarks(
  session: string,
  change?: { path: string; add: boolean },
) {
  return storedBookmarks(
    session,
    (path): path is string => typeof path === "string",
    change &&
      ((paths) => {
        const next = paths.filter((path) => path !== change.path);
        if (change.add) next.push(change.path);
        return next.sort();
      }),
  );
}
