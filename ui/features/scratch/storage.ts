import { z } from "zod";

const DATABASE = "grove-scratch-notes";
const NOTES = "notes";
const BODIES = "bodies";

const summarySchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1),
  language: z.string().min(1),
  archived: z.boolean(),
  revision: z.number().int().positive(),
});
const summariesSchema = z.array(summarySchema);
const bodySchema = z.string();

export type ScratchSummary = z.infer<typeof summarySchema>;
export type ScratchNote = ScratchSummary & { body: string };
export type ScratchDraft = Omit<ScratchNote, "revision">;

type WriteResult =
  | { status: "saved"; summary: ScratchSummary }
  | { status: "changed"; current: ScratchSummary | undefined }
  | { status: "duplicate" };

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      const notes = request.result.createObjectStore(NOTES, { keyPath: "id" });
      notes.createIndex("name", "name", { unique: true });
      request.result.createObjectStore(BODIES);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transact<T>(
  stores: string[],
  mode: "readonly" | "readwrite",
  operation: (transaction: IDBTransaction) => () => T,
) {
  const database = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction =
        mode === "readwrite"
          ? database.transaction(stores, mode, { durability: "strict" })
          : database.transaction(stores, mode);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("Scratch transaction aborted"));
      const result = operation(transaction);
      transaction.oncomplete = () => {
        try {
          resolve(result());
        } catch (error) {
          reject(error);
        }
      };
    });
  } finally {
    database.close();
  }
}

export function readScratchSummaries() {
  return transact([NOTES], "readonly", (transaction) => {
    const request = transaction.objectStore(NOTES).getAll();
    return () => summariesSchema.parse(request.result);
  });
}

export function readScratchSummary(id: string) {
  return transact([NOTES], "readonly", (transaction) => {
    const request = transaction.objectStore(NOTES).get(id);
    return () =>
      request.result === undefined
        ? undefined
        : summarySchema.parse(request.result);
  });
}

export function readScratchNote(id: string) {
  return transact([NOTES, BODIES], "readonly", (transaction) => {
    const summary = transaction.objectStore(NOTES).get(id);
    const body = transaction.objectStore(BODIES).get(id);
    return () =>
      summary.result === undefined && body.result === undefined
        ? undefined
        : {
            summary: summarySchema.parse(summary.result),
            body: bodySchema.parse(body.result),
          };
  });
}

export async function writeScratchNote(
  draft: ScratchDraft,
  expectedRevision: number,
): Promise<WriteResult> {
  const { body, ...metadata } = draft;
  const next = summarySchema.parse({
    ...metadata,
    revision: expectedRevision + 1,
  });
  try {
    return await transact<WriteResult>(
      [NOTES, BODIES],
      "readwrite",
      (transaction) => {
        const notes = transaction.objectStore(NOTES);
        const current = notes.get(next.id);
        let result: WriteResult = { status: "changed", current: undefined };
        current.onsuccess = () => {
          try {
            const previous =
              current.result === undefined
                ? undefined
                : summarySchema.parse(current.result);
            if ((previous?.revision ?? 0) !== expectedRevision) {
              result = { status: "changed", current: previous };
              return;
            }
            notes.put(next);
            transaction.objectStore(BODIES).put(body, next.id);
            result = { status: "saved", summary: next };
          } catch {
            transaction.abort();
          }
        };
        return () => result;
      },
    );
  } catch (error) {
    if (error instanceof DOMException && error.name === "ConstraintError")
      return { status: "duplicate" };
    throw error;
  }
}
