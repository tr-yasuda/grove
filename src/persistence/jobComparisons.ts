import type { DatabaseSync } from "node:sqlite";

// Capture the event boundary in the same transaction as the first terminal
// transition. Ordinary later turns in either child must not rewrite a result.
// The trigger also sees sessions interrupted during startup recovery.
export function ensureJobComparisons(database: DatabaseSync) {
  database.exec(`CREATE TABLE IF NOT EXISTS job_comparisons(
    child TEXT PRIMARY KEY REFERENCES sessions(id),
    source TEXT NOT NULL REFERENCES sessions(id),
    batch TEXT NOT NULL, side INTEGER NOT NULL CHECK(side IN (0,1)),
    target TEXT NOT NULL, command TEXT NOT NULL, created INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'running', ceiling INTEGER,
    UNIQUE(batch,side));
    CREATE INDEX IF NOT EXISTS job_comparison_source ON job_comparisons(source,created);
    UPDATE job_comparisons SET state='interrupted',ceiling=0 WHERE state='running' AND child IN (SELECT id FROM sessions WHERE state='ready');
    CREATE TRIGGER IF NOT EXISTS finish_job_comparison AFTER UPDATE OF state ON sessions
      WHEN OLD.state='running' AND NEW.state IN ('completed','failed','interrupted')
      BEGIN
        UPDATE job_comparisons SET state=NEW.state,
          ceiling=COALESCE((SELECT MAX(seq) FROM events WHERE sid=NEW.id),0)
        WHERE child=NEW.id AND state='running';
      END;`);
}
