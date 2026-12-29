import { z } from "zod";
import { randomUUID } from "node:crypto";
import type { Store } from "../../store.ts";
import { fileTextVersion } from "../editor/location.ts";
import { fileFingerprint, type PlannedReplacement } from "./replacementPlan.ts";

const journalFile = z.object({
  path: z.string(),
  before: z.string(),
  after: fileFingerprint,
  original: fileFingerprint,
  restore_key: z.uuid(),
  applied_created: fileFingerprint.nullable(),
  applied: fileFingerprint.nullable(),
  applied_version: fileFingerprint.nullable(),
  applied_synced: z.union([z.literal(0), z.literal(1)]),
  restored_created: fileFingerprint.nullable(),
  restored: fileFingerprint.nullable(),
  restored_version: fileFingerprint.nullable(),
  restored_synced: z.union([z.literal(0), z.literal(1)]),
});
const journalBatch = z.object({
  key: z.uuid(),
  staging: fileFingerprint.nullable(),
  staging_name: z.uuid().nullable(),
  stopped: z.string().nullable(),
  reverse_restore: z.union([z.literal(0), z.literal(1)]),
});

export type ReplacementAction = "applied" | "restored";
export type RecordedReplacement = z.infer<typeof journalBatch> & {
  files: z.infer<typeof journalFile>[];
};

export function beginReplacement(
  store: Store,
  session: string,
  key: string,
  files: PlannedReplacement[],
  { keep, reverseRestore }: { keep?: string; reverseRestore: boolean },
) {
  store.atomic(() => {
    if (keep)
      store.db
        .prepare("DELETE FROM replacement_batches WHERE sid=? AND key<>?")
        .run(session, keep);
    else
      store.db
        .prepare("DELETE FROM replacement_batches WHERE sid=?")
        .run(session);
    store.db
      .prepare(
        "INSERT INTO replacement_batches(sid, key, reverse_restore) VALUES (?, ?, ?)",
      )
      .run(session, key, Number(reverseRestore));
    const insert = store.db.prepare(`INSERT INTO replacement_files
      (batch, position, path, before, after, original, restore_key) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (const [position, file] of files.entries()) {
      insert.run(
        key,
        position,
        file.path,
        file.before,
        fileTextVersion(file.after),
        file.original,
        randomUUID(),
      );
    }
  });
}

export function replacementHistory(
  store: Store,
  session: string,
): RecordedReplacement[] {
  const batches = z
    .array(journalBatch)
    .parse(
      store.db
        .prepare(
          "SELECT key, staging, staging_name, stopped, reverse_restore FROM replacement_batches WHERE sid=? ORDER BY rowid DESC",
        )
        .all(session),
    );
  const files = store.db.prepare(
    "SELECT * FROM replacement_files WHERE batch=? ORDER BY position",
  );
  return batches.map((batch) => ({
    ...batch,
    files: z.array(journalFile).parse(files.all(batch.key)),
  }));
}

export function recordStaging(
  store: Store,
  key: string,
  staging: { identity: string; name: string },
) {
  store.db
    .prepare(
      "UPDATE replacement_batches SET staging=?, staging_name=? WHERE key=?",
    )
    .run(staging.identity, staging.name, key);
}

export function recordInterruption(store: Store, key: string, stopped: string) {
  store.db
    .prepare("UPDATE replacement_batches SET stopped=? WHERE key=?")
    .run(stopped, key);
}

export function markReplacementFile(
  store: Store,
  key: string,
  path: string,
  action: ReplacementAction,
  update:
    | { created: string }
    | { prepared: string }
    | { version: string }
    | { synced: true },
) {
  let result;
  if ("created" in update) {
    result = store.db
      .prepare(`UPDATE replacement_files
      SET ${action}_created=?, ${action}=NULL, ${action}_version=NULL, ${action}_synced=0
      WHERE batch=? AND path=?`)
      .run(update.created, key, path);
  } else if ("prepared" in update) {
    result = store.db
      .prepare(
        `UPDATE replacement_files SET ${action}=? WHERE batch=? AND path=?`,
      )
      .run(update.prepared, key, path);
  } else if ("version" in update) {
    result = store.db
      .prepare(
        `UPDATE replacement_files SET ${action}_version=? WHERE batch=? AND path=?`,
      )
      .run(update.version, key, path);
  } else {
    result = store.db
      .prepare(
        `UPDATE replacement_files SET ${action}_synced=1 WHERE batch=? AND path=?`,
      )
      .run(key, path);
  }
  if (result.changes !== 1)
    throw Error("置換の復元記録がありません。差分を確認し直してください。");
}
