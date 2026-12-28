import { z } from "zod";
import {
  hasAllowedSnippetBodyLength,
  MAX_SNIPPET_NAME_LENGTH,
  SNIPPET_NAME_PATTERN,
} from "./snippetText.ts";

const DATABASE = "grove-code-snippets";
const STORE = "profile";
const PROFILE_SNIPPETS = "snippets";

// Bound registered code in one profile to 1,048,576 UTF-16 code units.
export const MAX_SNIPPETS = 64;

const snippetSchema = z.object({
  name: z.string().regex(SNIPPET_NAME_PATTERN).max(MAX_SNIPPET_NAME_LENGTH),
  body: z.string().refine(hasAllowedSnippetBodyLength),
});
export const snippetsSchema = z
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

type SnippetConflict = "duplicate" | "outdated" | "full";

type SnippetStoreResult<Conflict extends SnippetConflict = SnippetConflict> = {
  snippets: Snippet[];
  conflict?: Conflict;
};

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function profileSnippets(change?: SnippetChange) {
  if (!change) return readOrUpdateSnippets();
  return readOrUpdateSnippets((stored) => {
    const { previous, next } = change;
    const original = previous
      ? stored.find(({ name }) => name === previous.name)
      : undefined;
    if (previous && original?.body !== previous.body)
      return { snippets: stored, conflict: "outdated" };

    const snippets = stored.filter((snippet) => snippet !== original);
    if (next) {
      if (!snippetSchema.safeParse(next).success)
        throw new Error("Invalid snippet");
      if (snippets.some(({ name }) => name === next.name))
        return { snippets: stored, conflict: "duplicate" };
      if (snippets.length >= MAX_SNIPPETS)
        return { snippets: stored, conflict: "full" };
      snippets.push(next);
    }
    return { snippets };
  });
}

export function importProfileSnippets(
  changes: readonly { received: Snippet; expectedBody?: string }[],
) {
  if (changes.length === 0) return readOrUpdateSnippets<never>();
  return readOrUpdateSnippets<"outdated" | "full">((stored) => {
    const registered = new Map(
      stored.map((snippet) => [snippet.name, snippet]),
    );
    for (const { received, expectedBody } of changes) {
      if (registered.get(received.name)?.body !== expectedBody)
        return { snippets: stored, conflict: "outdated" };
      registered.set(received.name, received);
    }
    if (registered.size > MAX_SNIPPETS)
      return { snippets: stored, conflict: "full" };
    return { snippets: snippetsSchema.parse(Array.from(registered.values())) };
  });
}

async function readOrUpdateSnippets<Conflict extends SnippetConflict>(
  update?: (stored: Snippet[]) => SnippetStoreResult<Conflict>,
) {
  const database = await openDatabase();
  try {
    return await new Promise<SnippetStoreResult<Conflict>>(
      (resolve, reject) => {
        const transaction = update
          ? database.transaction(STORE, "readwrite", { durability: "strict" })
          : database.transaction(STORE);
        const store = transaction.objectStore(STORE);
        const request = store.get(PROFILE_SNIPPETS);
        let result: SnippetStoreResult<Conflict> = { snippets: [] };
        transaction.oncomplete = () => resolve(result);
        transaction.onabort = () =>
          reject(transaction.error ?? new Error("Snippet transaction aborted"));
        request.onsuccess = () => {
          const stored = snippetsSchema.safeParse(request.result ?? []);
          if (!stored.success) {
            transaction.abort();
            return;
          }
          try {
            result = update ? update(stored.data) : { snippets: stored.data };
            if (update && !result.conflict) {
              result.snippets.sort((left, right) =>
                left.name.localeCompare(right.name),
              );
              store.put(result.snippets, PROFILE_SNIPPETS);
            }
          } catch {
            transaction.abort();
          }
        };
      },
    );
  } finally {
    database.close();
  }
}
