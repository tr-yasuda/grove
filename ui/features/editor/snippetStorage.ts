import { z } from "zod";
import {
  MAX_SNIPPET_NAME_LENGTH,
  SNIPPET_NAME_PATTERN,
} from "./snippetText.ts";

const DATABASE = "grove-code-snippets";
const STORE = "profile";
const PROFILE_SNIPPETS = "snippets";

export const MAX_SNIPPET_BODY_LENGTH = 16_384;
// Bound registered code in one profile to 1,048,576 UTF-16 code units.
export const MAX_SNIPPETS = 64;

const snippetSchema = z.object({
  name: z.string().regex(SNIPPET_NAME_PATTERN).max(MAX_SNIPPET_NAME_LENGTH),
  body: z.string().min(1).max(MAX_SNIPPET_BODY_LENGTH),
});
const snippetsSchema = z
  .array(snippetSchema)
  .max(MAX_SNIPPETS)
  .refine(
    (snippets) =>
      new Set(snippets.map(({ name }) => name)).size === snippets.length,
  );

export type Snippet = z.infer<typeof snippetSchema>;
export type SnippetChange =
  | { previous?: Snippet; next: Snippet }
  | { previous: Snippet; next?: undefined };

type SnippetStoreResult = {
  snippets: Snippet[];
  conflict?: "duplicate" | "outdated" | "full";
};

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function profileSnippets(change?: SnippetChange) {
  const database = await openDatabase();
  try {
    return await new Promise<SnippetStoreResult>((resolve, reject) => {
      const transaction = change
        ? database.transaction(STORE, "readwrite", { durability: "strict" })
        : database.transaction(STORE);
      const store = transaction.objectStore(STORE);
      const request = store.get(PROFILE_SNIPPETS);
      let result: SnippetStoreResult = { snippets: [] };
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("Snippet transaction aborted"));
      request.onsuccess = () => {
        const stored = snippetsSchema.safeParse(request.result ?? []);
        if (!stored.success) {
          transaction.abort();
          return;
        }
        result = { snippets: stored.data };
        if (!change) return;

        const { previous, next } = change;
        const original = previous
          ? stored.data.find(({ name }) => name === previous.name)
          : undefined;
        if (previous && original?.body !== previous.body) {
          result.conflict = "outdated";
          return;
        }
        const updated = stored.data.filter((snippet) => snippet !== original);
        if (next) {
          if (!snippetSchema.safeParse(next).success) {
            transaction.abort();
            return;
          }
          if (updated.some(({ name }) => name === next.name)) {
            result.conflict = "duplicate";
            return;
          }
          if (updated.length >= MAX_SNIPPETS) {
            result.conflict = "full";
            return;
          }
          updated.push(next);
        }
        updated.sort((left, right) => left.name.localeCompare(right.name));
        try {
          store.put(updated, PROFILE_SNIPPETS);
          result.snippets = updated;
        } catch {
          transaction.abort();
        }
      };
    });
  } finally {
    database.close();
  }
}
