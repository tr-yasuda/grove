import type { DatabaseSync } from "node:sqlite";

// Called inside the same migration transaction as sessions and session_forks.
export function ensureCandidateTables(database: DatabaseSync) {
  database.exec(`CREATE TABLE IF NOT EXISTS candidate_groups(
 id TEXT PRIMARY KEY, source TEXT NOT NULL REFERENCES sessions(id), tree TEXT NOT NULL,
 prompt TEXT NOT NULL, total INTEGER NOT NULL CHECK (total >= 2));
 CREATE INDEX IF NOT EXISTS candidate_sources ON candidate_groups(source);
 CREATE TABLE IF NOT EXISTS candidate_members(
 candidate TEXT PRIMARY KEY REFERENCES sessions(id), batch TEXT NOT NULL REFERENCES candidate_groups(id),
 reviewer TEXT UNIQUE REFERENCES sessions(id), reviewed TEXT,
 CHECK ((reviewer IS NULL) = (reviewed IS NULL)));
 CREATE INDEX IF NOT EXISTS candidate_batches ON candidate_members(batch);`);
}
