import type { DatabaseSync } from "node:sqlite";
import { activitySchema, checkpointSchema } from "./records.ts";
import { decodeJobResult } from "../build/jobResult.ts";
// Bound each renderer IPC page and the in-memory conversation search index.
const ACTIVITY_PAGE_SIZE = 150;
const HISTORY_EXCERPT_CHARS = 4096;
const SEARCH_HISTORY_LIMIT = 10_000;

export class ActivityRepository {
  private readonly database: DatabaseSync;
  constructor(database: DatabaseSync) {
    this.database = database;
  }
  log(sessionId: string, kind: string, text: string) {
    const insertion = this.database
      .prepare("INSERT INTO events(sid,kind,text,time) VALUES(?,?,?,?)")
      .run(sessionId, kind, text, Date.now());
    return Number(insertion.lastInsertRowid);
  }
  events(sessionId: string, until = Number.MAX_SAFE_INTEGER) {
    return this.database
      .prepare(
        "SELECT * FROM events WHERE sid=? AND seq<=? ORDER BY seq DESC LIMIT ?",
      )
      .all(sessionId, until, ACTIVITY_PAGE_SIZE)
      .reverse()
      .map((row) => activitySchema.parse(row));
  }
  jobResult(sessionId: string, sequence: number) {
    const row = this.database
      .prepare(
        "SELECT text FROM events WHERE sid=? AND seq=? AND kind='jobResult'",
      )
      .get(sessionId, sequence);
    if (typeof row?.text === "string") return decodeJobResult(row.text);
  }
  history(after = 0) {
    return this.database
      .prepare(
        "SELECT seq,sid,kind,substr(text,1,?) text,time FROM events WHERE seq>? AND kind IN ('user','assistant','delta') ORDER BY seq DESC LIMIT ?",
      )
      .all(HISTORY_EXCERPT_CHARS, after, SEARCH_HISTORY_LIMIT)
      .map((row) => activitySchema.parse(row));
  }
  latestRevision(sessionId: string) {
    return this.database
      .prepare(
        "SELECT rev FROM points WHERE sid=? ORDER BY time DESC,rowid DESC LIMIT 1",
      )
      .get(sessionId)?.rev;
  }
  points(sessionId: string) {
    return this.database
      .prepare(
        "SELECT rev,label,time FROM points WHERE sid=? ORDER BY time DESC,rowid DESC",
      )
      .all(sessionId)
      .map((row) => checkpointSchema.parse(row));
  }
  point(sessionId: string, rev: string, label: string, time = Date.now()) {
    this.database
      .prepare("INSERT INTO points VALUES(?,?,?,?)")
      .run(sessionId, rev, label, time);
  }
}
