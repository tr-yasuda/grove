import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  usageSchema,
  type Usage,
  tokenMethod,
  limitsMethod,
} from "../modules/codex/usage.ts";

export function ensureUsage(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS codex_usage(
    seq INTEGER PRIMARY KEY, sid TEXT NOT NULL REFERENCES sessions(id),
    method TEXT NOT NULL, observed INTEGER NOT NULL, body TEXT);
    CREATE INDEX IF NOT EXISTS usage_by_session ON codex_usage(sid,seq);`);
}

const unavailable = new WeakMap<DatabaseSync, Set<string>>();
// A start marker makes an unsupported turn unknown without erasing history.
export function startUsage(db: DatabaseSync, id: string) {
  const sessions = unavailable.get(db) ?? new Set<string>();
  sessions.add(id);
  unavailable.set(db, sessions);
  db.prepare("INSERT INTO codex_usage(sid,method,observed) VALUES(?,?,?)").run(
    id,
    "start",
    Date.now(),
  );
  unavailable.get(db)?.delete(id);
}

export function recordUsage(
  db: DatabaseSync,
  id: string,
  method: string,
  usage: Usage,
) {
  db.prepare(
    "INSERT INTO codex_usage(sid,method,observed,body) VALUES(?,?,?,?)",
  ).run(id, method, Date.now(), JSON.stringify(usage));
  unavailable.get(db)?.delete(id);
}

function parse(value: unknown) {
  if (typeof value !== "string") return;
  try {
    return usageSchema.safeParse(JSON.parse(value)).data;
  } catch {
    return undefined;
  }
}
export function currentUsage(db: DatabaseSync, id: string): { usage?: Usage } {
  if (unavailable.get(db)?.has(id)) return {};
  const usage = parse(
    db
      .prepare(
        "SELECT body FROM codex_usage WHERE sid=? ORDER BY seq DESC LIMIT 1",
      )
      .get(id)?.body,
  );
  return usage ? { usage } : {};
}

// Only fetch historical samples when the user requests the next page.
const PAGE_SIZE = 30;
const rowSchema = z.object({
  seq: z.int().positive(),
  observed: z.int().nonnegative().max(8_640_000_000_000_000),
  method: z.enum([tokenMethod, limitsMethod]),
  body: z.string(),
});
export function usageHistory(
  db: DatabaseSync,
  id: string,
  before = Number.MAX_SAFE_INTEGER,
) {
  const rows = db
    .prepare(
      "SELECT seq,observed,method,body FROM codex_usage WHERE sid=? AND seq<? AND body IS NOT NULL ORDER BY seq DESC LIMIT ?",
    )
    .all(id, before, PAGE_SIZE + 1);
  const entries = rows.slice(0, PAGE_SIZE).map((row) => {
    const { seq, method, observed, body } = rowSchema.parse(row);
    return { seq, method, observed, usage: parse(body) };
  });
  return {
    entries,
    next: rows.length > PAGE_SIZE ? entries.at(-1)?.seq : undefined,
  };
}
