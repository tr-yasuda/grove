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
		this.database
			.prepare("INSERT INTO notes(id,sid,body) VALUES(?,?,?)")
			.run(randomUUID(), sessionId, JSON.stringify(commentSchema.parse(note)));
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
			"UPDATE notes SET delivery='sending',attempt=? WHERE id=? AND sid=? AND sent=0 AND ((delivery='draft' AND attempt IS NULL) OR (delivery='uncertain' AND attempt=?))",
		);
		for (const note of notes) {
			if (
				claim.run(randomUUID(), note.id, sessionId, note.retryToken).changes !==
				1
			)
				throw Error("レビューは更新済みです。もう一度確認してください。");
		}
	}
	settleDelivery(sessionId: string, reviewIds: string[], completed: boolean) {
		const sentAt = completed ? Date.now() : 0;
		const update = this.database.prepare(
			"UPDATE notes SET delivery=?,sent=? WHERE sid=? AND id=? AND delivery='sending'",
		);
		for (const noteId of reviewIds) {
			const count = update.run(
				completed ? "sent" : "uncertain",
				sentAt,
				sessionId,
				noteId,
			).changes;
			if (completed && count !== 1)
				throw Error("レビュー送信の確定に失敗しました。");
		}
	}
}
