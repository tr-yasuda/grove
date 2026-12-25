import type { DatabaseSync } from "node:sqlite";
const WRITE_LOCK_TIMEOUT_MS = 3000;
export function migrateAndRecover(database: DatabaseSync) {
	database.exec(
		`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=${WRITE_LOCK_TIMEOUT_MS}; PRAGMA synchronous=FULL`,
	);
	const schemaVersion = database
		.prepare("pragma user_version")
		.get()?.user_version;
	if (schemaVersion === 0)
		database.exec(`BEGIN IMMEDIATE;
 CREATE TABLE sessions(id TEXT PRIMARY KEY,name TEXT,repo TEXT,cwd TEXT UNIQUE,base TEXT,state TEXT,thread TEXT,archived INTEGER DEFAULT 0);
 CREATE TABLE events(seq INTEGER PRIMARY KEY,sid TEXT REFERENCES sessions,kind TEXT,text TEXT,time INTEGER);
 CREATE INDEX log ON events(sid,seq);
 CREATE TABLE notes(id TEXT PRIMARY KEY,sid TEXT REFERENCES sessions,body TEXT,sent INTEGER DEFAULT 0);
 CREATE TABLE points(sid TEXT REFERENCES sessions,rev TEXT,label TEXT,time INTEGER);
 PRAGMA user_version=1; COMMIT;`);
	else if (schemaVersion !== 1 && schemaVersion !== 2)
		throw Error("このデータベースのバージョンには対応していません。");
	atomic(database, () => {
		if (schemaVersion !== 2) {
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
		database.exec(`UPDATE notes SET delivery='uncertain' WHERE delivery='sending';
 UPDATE sessions SET state='interrupted' WHERE state IN ('running','waiting');`);
	});
}
export function atomic(database: DatabaseSync, fn: () => void) {
	database.exec("BEGIN IMMEDIATE");
	try {
		fn();
		database.exec("COMMIT");
	} catch (e) {
		database.exec("ROLLBACK");
		throw e;
	}
}
