import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import {
  commentSchema,
  noteSchema,
  type Comment,
  type Note,
} from "./comment.ts";
export class ReviewRepository {
  private readonly database: DatabaseSync;
  constructor(database: DatabaseSync) {
    this.database = database;
  }
  discard(sessionId: string, noteId: string) {
    this.database
      .prepare("DELETE FROM notes WHERE id=? AND sid=? AND sent=0")
      .run(noteId, sessionId);
  }
  note(sessionId: string, note: Comment) {
    const id = randomUUID();
    this.database
      .prepare("INSERT INTO notes(id,sid,body) VALUES(?,?,?)")
      .run(id, sessionId, JSON.stringify(commentSchema.parse(note)));
    return id;
  }
  notes(sessionId: string): Note[] {
    return this.database
      .prepare("SELECT * FROM notes WHERE sid=? ORDER BY rowid")
      .all(sessionId)
      .map((row) =>
        noteSchema.parse({
          ...commentSchema.parse(JSON.parse(String(row.body))),
          id: row.id,
          sid: sessionId,
          sent: row.sent,
          delivery: row.delivery,
          retryToken: row.delivery === "uncertain" ? row.attempt : "",
        }),
      );
  }
  // The caller commits the whole batch, checkpoint and prompt in one transaction.
  claimForDelivery(
    sessionId: string,
    notes: Note[],
    confirmations: string[],
    rev: string,
  ) {
    if (
      !notes.length ||
      notes.some(
        (note) => note.sid !== sessionId || note.target !== rev || note.sent,
      )
    )
      throw Error("レビュー対象を確認してください。");
    const expected = notes
      .filter((note) => note.delivery === "uncertain")
      .map((note) => note.retryToken);
    if (
      expected.length !== confirmations.length ||
      expected.some((token) => !confirmations.includes(token))
    )
      throw Error(
        "前回の送信結果が不明です。履歴を確認し、再送を明示してください。",
      );
    const claim = this.database.prepare(
      "UPDATE notes SET delivery='sending',attempt=? WHERE id=? AND sid=? AND sent=0 AND delivery=? AND ((delivery='draft' AND attempt IS NULL) OR (delivery='uncertain' AND attempt=?))",
    );
    for (const note of notes) {
      if (
        claim.run(
          randomUUID(),
          note.id,
          sessionId,
          note.delivery,
          note.retryToken,
        ).changes !== 1
      )
        throw Error("レビューは更新済みです。もう一度確認してください。");
    }
  }
  settleDelivery(sessionId: string, reviewIds: string[], completed: boolean) {
    const sentAt = completed ? Date.now() : 0;
    // One active turn owns all sending rows for this session. Check both
    // directions inside Store.finish's transaction so missing IDs cannot
    // silently strand part of a batch while the session becomes terminal.
    const settled = this.database
      .prepare(
        "UPDATE notes SET delivery=?,sent=? WHERE sid=? AND delivery='sending' RETURNING id",
      )
      .all(completed ? "sent" : "uncertain", sentAt, sessionId);
    // Cancellation and failure can also occur before the initial claim.
    if (!completed && !settled.length) return;
    const expectedIds = new Set(reviewIds);
    if (
      settled.length !== reviewIds.length ||
      settled.some((row) => !expectedIds.has(String(row.id)))
    )
      throw Error("レビュー送信の確定に失敗しました。");
  }
}
