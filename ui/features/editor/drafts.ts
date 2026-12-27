// Recovery copies are isolated by session and path. They never replace worktree files.
export type Draft = {
  key: string;
  base: string;
  pendingBase?: string;
  text: string;
  bookmarkPositions?: [string, number | null][];
  unverifiedBookmarkPositions?: [string, number | null][];
  time: number;
};
const RECOVERY_SCHEMA_VERSION = 1;
const DRAFT_STORE = "buffers";
let openingDatabase: Promise<IDBDatabase> | undefined;
function database() {
  openingDatabase ??= new Promise<IDBDatabase>((resolve, reject) => {
    const openRequest = indexedDB.open(
      "grove-recovery",
      RECOVERY_SCHEMA_VERSION,
    );
    openRequest.onupgradeneeded = () =>
      openRequest.result.createObjectStore(DRAFT_STORE, { keyPath: "key" });
    openRequest.onerror = () => {
      openingDatabase = undefined;
      reject(openRequest.error);
    };
    openRequest.onsuccess = () => {
      const recoveryDatabase = openRequest.result;
      recoveryDatabase.onclose = () => {
        openingDatabase = undefined;
      };
      recoveryDatabase.onversionchange = () => {
        recoveryDatabase.close();
        openingDatabase = undefined;
      };
      resolve(recoveryDatabase);
    };
  });
  return openingDatabase;
}
export async function getDraft(key: string) {
  const recoveryDatabase = await database();
  return new Promise<Draft | undefined>((resolve, reject) => {
    const draftRequest = recoveryDatabase
      .transaction(DRAFT_STORE)
      .objectStore(DRAFT_STORE)
      .get(key);
    draftRequest.onsuccess = () => resolve(draftRequest.result);
    draftRequest.onerror = () => reject(draftRequest.error);
  });
}
export async function putDraft(
  key: string,
  base: string,
  text: string,
  pendingBase?: string,
  bookmarkPositions?: [string, number | null][],
  unverifiedBookmarkPositions?: [string, number | null][],
) {
  const recoveryDatabase = await database();
  return new Promise<boolean>((resolve, reject) => {
    const writeTransaction = recoveryDatabase.transaction(
      DRAFT_STORE,
      "readwrite",
      { durability: "strict" },
    );
    const draftStore = writeTransaction.objectStore(DRAFT_STORE);
    const needsRecovery =
      text !== base || (pendingBase !== undefined && text !== pendingBase);
    if (needsRecovery)
      draftStore.put({
        key,
        base,
        pendingBase,
        text,
        bookmarkPositions,
        unverifiedBookmarkPositions,
        time: Date.now(),
      } satisfies Draft);
    else draftStore.delete(key);
    writeTransaction.oncomplete = () => resolve(needsRecovery);
    writeTransaction.onabort = () => reject(writeTransaction.error);
  });
}
