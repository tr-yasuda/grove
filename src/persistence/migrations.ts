import { ensureLocalWorkItems } from "./localWorkItems.ts";
import { ensureUsage } from "./usage.ts";
import { ensureCandidateTables } from "./candidateTables.ts";
import { ensureComparisonScreenshots } from "./comparisonScreenshots.ts";
import { ensureJobComparisons } from "./jobComparisons.ts";
import type { DatabaseSync } from "node:sqlite";
const WRITE_LOCK_TIMEOUT_MS = 3000;
export function migrateAndRecover(database: DatabaseSync) {
  database.exec(
    `PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=${WRITE_LOCK_TIMEOUT_MS}; PRAGMA synchronous=FULL`,
  );
  const schemaVersion = database
    .prepare("pragma user_version")
    .get()?.user_version;
  if (
    typeof schemaVersion !== "number" ||
    !Number.isInteger(schemaVersion) ||
    schemaVersion < 0 ||
    schemaVersion > 4
  )
    throw Error("このデータベースのバージョンには対応していません。");
  if (schemaVersion === 0)
    database.exec(`BEGIN IMMEDIATE;
 CREATE TABLE sessions(id TEXT PRIMARY KEY,name TEXT,repo TEXT,cwd TEXT UNIQUE,base TEXT,state TEXT,thread TEXT,archived INTEGER DEFAULT 0);
 CREATE TABLE events(seq INTEGER PRIMARY KEY,sid TEXT REFERENCES sessions,kind TEXT,text TEXT,time INTEGER);
 CREATE INDEX log ON events(sid,seq);
 CREATE TABLE notes(id TEXT PRIMARY KEY,sid TEXT REFERENCES sessions,body TEXT,sent INTEGER DEFAULT 0);
 CREATE TABLE points(sid TEXT REFERENCES sessions,rev TEXT,label TEXT,time INTEGER);
 PRAGMA user_version=1; COMMIT;`);
  atomic(database, () => {
    database.exec(
      "CREATE TABLE IF NOT EXISTS task_dependencies(task TEXT REFERENCES sessions(id),prerequisite TEXT REFERENCES sessions(id),PRIMARY KEY(task,prerequisite),CHECK(task<>prerequisite))",
    );
    ensureCandidateTables(database);
    ensureLocalWorkItems(database);
    if (schemaVersion < 2) {
      // Legacy rows had no in-flight marker. Require confirmation for drafts
      // from a session interrupted during migration rather than assuming delivery.
      database.exec(`ALTER TABLE notes ADD COLUMN delivery TEXT NOT NULL DEFAULT 'draft'
 CHECK(delivery IN ('draft','sending','uncertain','sent'));
 ALTER TABLE notes ADD COLUMN attempt TEXT;
 UPDATE notes SET delivery='sent' WHERE sent>0;
 UPDATE notes SET delivery='uncertain',attempt=hex(randomblob(16))
 WHERE sent=0 AND sid IN (SELECT id FROM sessions WHERE state IN ('running','waiting'));
 PRAGMA user_version=2;`);
    }
    if (schemaVersion < 3)
      database.exec(`CREATE TABLE pending_sessions(
 id TEXT PRIMARY KEY, repo TEXT NOT NULL, cwd TEXT NOT NULL UNIQUE,
 name TEXT NOT NULL, base TEXT NOT NULL);
 PRAGMA user_version=3;`);
    ensureUsage(database);
    // Early v1 profiles can lack the activity table referenced by the comparison trigger.
    if (schemaVersion === 1)
      database.exec(`CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,sid TEXT REFERENCES sessions,kind TEXT,text TEXT,time INTEGER);
        CREATE INDEX IF NOT EXISTS log ON events(sid,seq);`);
    ensureJobComparisons(database);
    ensureComparisonScreenshots(database);
    if (schemaVersion < 4)
      database.exec(`ALTER TABLE sessions ADD COLUMN provider TEXT NOT NULL DEFAULT 'codex' CHECK(provider IN ('codex','claude'));
 ALTER TABLE pending_sessions ADD COLUMN provider TEXT NOT NULL DEFAULT 'codex' CHECK(provider IN ('codex','claude'));
 PRAGMA user_version=4;`);
    database.exec(`CREATE TABLE IF NOT EXISTS github_sends(sid TEXT PRIMARY KEY REFERENCES sessions,receipt TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS github_applied(sid TEXT NOT NULL REFERENCES sessions,version TEXT NOT NULL,PRIMARY KEY(sid,version));
 CREATE TABLE IF NOT EXISTS initial_drafts(sid TEXT PRIMARY KEY,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS prompt_submissions(sid TEXT NOT NULL REFERENCES sessions(id),submission_id TEXT NOT NULL,PRIMARY KEY(sid,submission_id));
 CREATE TABLE IF NOT EXISTS github_links(sid TEXT PRIMARY KEY REFERENCES sessions,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS session_forks(
 child TEXT PRIMARY KEY, source TEXT NOT NULL REFERENCES sessions(id),
 tree TEXT NOT NULL, until INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS sending_notes ON notes(sid) WHERE delivery='sending';
 CREATE INDEX IF NOT EXISTS session_points ON points(sid,time);
 CREATE TABLE IF NOT EXISTS partial_recovery(sid TEXT PRIMARY KEY REFERENCES sessions,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS file_stage_recovery(sid TEXT PRIMARY KEY REFERENCES sessions,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS staged_commit_recovery(
 sid TEXT PRIMARY KEY REFERENCES sessions(id),request TEXT NOT NULL,
 branch TEXT NOT NULL,head TEXT NOT NULL,tree TEXT NOT NULL,result TEXT);
 CREATE TABLE IF NOT EXISTS replacement_batches(
 key TEXT PRIMARY KEY, sid TEXT NOT NULL REFERENCES sessions(id), staging TEXT, staging_name TEXT, stopped TEXT,
 reverse_restore INTEGER NOT NULL DEFAULT 0 CHECK(reverse_restore IN (0,1)));
 CREATE INDEX IF NOT EXISTS replacement_batches_session ON replacement_batches(sid);
 CREATE TABLE IF NOT EXISTS replacement_files(
 batch TEXT NOT NULL REFERENCES replacement_batches(key) ON DELETE CASCADE,
 position INTEGER NOT NULL, path TEXT NOT NULL, before TEXT NOT NULL, after TEXT NOT NULL,
 original TEXT NOT NULL, restore_key TEXT NOT NULL,
 applied_created TEXT, applied TEXT, applied_version TEXT, applied_synced INTEGER DEFAULT 0,
 restored_created TEXT, restored TEXT, restored_version TEXT, restored_synced INTEGER DEFAULT 0,
 PRIMARY KEY(batch, path));
 CREATE TABLE IF NOT EXISTS job_checkpoints(
 sid TEXT NOT NULL REFERENCES sessions, run_id TEXT NOT NULL,
 before_revision TEXT NOT NULL, after_revision TEXT NOT NULL, PRIMARY KEY(sid,run_id));
 UPDATE notes SET delivery='uncertain' WHERE delivery='sending';
 UPDATE sessions SET state='interrupted' WHERE state IN ('running','waiting');`);
    if (
      !database
        .prepare(
          "SELECT 1 FROM pragma_table_info('replacement_batches') WHERE name='reverse_restore'",
        )
        .get()
    )
      database.exec(
        "ALTER TABLE replacement_batches ADD COLUMN reverse_restore INTEGER NOT NULL DEFAULT 0 CHECK(reverse_restore IN (0,1))",
      );
    if (
      !database
        .prepare(
          "SELECT 1 FROM pragma_table_info('pending_sessions') WHERE name='github_link'",
        )
        .get()
    )
      database.exec("ALTER TABLE pending_sessions ADD COLUMN github_link TEXT");
    if (
      !database
        .prepare(
          "SELECT 1 FROM pragma_table_info('github_sends') WHERE name='draft_version'",
        )
        .get()
    )
      database.exec("ALTER TABLE github_sends ADD COLUMN draft_version TEXT");
  });
}
export function atomic(database: DatabaseSync, fn: () => void) {
  database.exec("BEGIN IMMEDIATE");
  try {
    fn();
    database.exec("COMMIT");
  } catch (e) {
    // SQLITE_FULL and RAISE(ROLLBACK, ...) can already end this transaction.
    // A second rollback would replace the storage failure with a new error.
    if (database.isTransaction) database.exec("ROLLBACK");
    throw e;
  }
}
