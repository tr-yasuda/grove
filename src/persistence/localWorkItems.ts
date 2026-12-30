import type { DatabaseSync } from "node:sqlite";

export function ensureLocalWorkItems(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS local_work_items (
      sid TEXT NOT NULL REFERENCES sessions(id),
      id TEXT NOT NULL,
      title TEXT NOT NULL,
      done INTEGER NOT NULL DEFAULT 0 CHECK(done IN (0,1)),
      status_version INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(sid,id)
    );
    CREATE TABLE IF NOT EXISTS local_work_item_links (
      sid TEXT NOT NULL,
      item_id TEXT NOT NULL,
      id TEXT NOT NULL,
      source_base TEXT NOT NULL,
      base TEXT NOT NULL,
      target TEXT NOT NULL,
      old_path TEXT NOT NULL,
      path TEXT NOT NULL,
      status TEXT NOT NULL,
      mode_change TEXT,
      PRIMARY KEY(sid,item_id,id),
      UNIQUE(sid,item_id,base,target,old_path,path,status),
      FOREIGN KEY(sid,item_id) REFERENCES local_work_items(sid,id)
    );
    CREATE TABLE IF NOT EXISTS local_work_item_operations (
      sid TEXT NOT NULL,
      item_id TEXT NOT NULL,
      id TEXT NOT NULL,
      request TEXT NOT NULL,
      PRIMARY KEY(sid,id),
      FOREIGN KEY(sid,item_id) REFERENCES local_work_items(sid,id)
    );`);
}
