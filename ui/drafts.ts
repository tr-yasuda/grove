// Recovery copies are isolated by session and path. They never replace worktree files.
export type Draft = { key: string; base: string; text: string; time: number };
let opening: Promise<IDBDatabase> | undefined;
function database() {
	opening ??= new Promise<IDBDatabase>((resolve, reject) => {
		const r = indexedDB.open("grove-recovery", 1);
		r.onupgradeneeded = () =>
			r.result.createObjectStore("buffers", { keyPath: "key" });
		r.onerror = () => {
			opening = undefined;
			reject(r.error);
		};
		r.onsuccess = () => {
			const db = r.result;
			db.onclose = () => {
				opening = undefined;
			};
			db.onversionchange = () => {
				db.close();
				opening = undefined;
			};
			resolve(db);
		};
	});
	return opening;
}
export async function getDraft(key: string) {
	const db = await database();
	return new Promise<Draft | undefined>((resolve, reject) => {
		const r = db.transaction("buffers").objectStore("buffers").get(key);
		r.onsuccess = () => resolve(r.result);
		r.onerror = () => reject(r.error);
	});
}
export async function putDraft(key: string, base: string, text: string) {
	const db = await database();
	return new Promise<void>((resolve, reject) => {
		const t = db.transaction("buffers", "readwrite", { durability: "strict" });
		const store = t.objectStore("buffers");
		if (text === base) store.delete(key);
		else store.put({ key, base, text, time: Date.now() });
		t.oncomplete = () => resolve();
		t.onabort = () => reject(t.error);
	});
}
