import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";

export type Session = {
	id: string;
	name: string;
	repo: string;
	cwd: string;
	base: string;
	state:
		| "ready"
		| "running"
		| "waiting"
		| "failed"
		| "completed"
		| "interrupted";
	thread?: string | null;
	archived: number;
};
export type Entry = {
	seq: number;
	sid: string;
	kind: string;
	text: string;
	time: number;
};
export type Comment = {
	path: string;
	oldPath: string;
	base: string;
	target: string;
	side: "old" | "new";
	start: number;
	end: number;
	code: string;
	text: string;
};
export type Note = Comment & {
	id: string;
	sid: string;
	sent: number;
	delivery: "draft" | "sending" | "uncertain" | "sent";
	retryToken: string;
};
export type Point = { rev: string; label: string; time: number };
export class Store {
	db: DatabaseSync;
	constructor(path: string) {
		this.db = new DatabaseSync(path);
		this.db.exec(
			"PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL",
		);
		const v = this.db.prepare("pragma user_version").get()?.user_version;
		if (v === 0)
			this.db.exec(`BEGIN IMMEDIATE;
 CREATE TABLE sessions(id TEXT PRIMARY KEY,name TEXT,repo TEXT,cwd TEXT UNIQUE,base TEXT,state TEXT,thread TEXT,archived INTEGER DEFAULT 0);
 CREATE TABLE events(seq INTEGER PRIMARY KEY,sid TEXT REFERENCES sessions,kind TEXT,text TEXT,time INTEGER);
 CREATE INDEX log ON events(sid,seq);
 CREATE TABLE notes(id TEXT PRIMARY KEY,sid TEXT REFERENCES sessions,body TEXT,sent INTEGER DEFAULT 0);
 CREATE TABLE points(sid TEXT REFERENCES sessions,rev TEXT,label TEXT,time INTEGER);
 PRAGMA user_version=1; COMMIT;`);
		else if (v !== 1 && v !== 2)
			throw Error("このデータベースのバージョンには対応していません。");
		this.atomic(() => {
			if (v !== 2) {
				// Legacy rows had no in-flight marker. Require confirmation for drafts
				// from a session interrupted during migration rather than assuming delivery.
				this.db.exec(`ALTER TABLE notes ADD COLUMN delivery TEXT NOT NULL DEFAULT 'draft'
 CHECK(delivery IN ('draft','sending','uncertain','sent'));
 ALTER TABLE notes ADD COLUMN attempt TEXT;
 UPDATE notes SET delivery='sent' WHERE sent>0;
 UPDATE notes SET delivery='uncertain',attempt=hex(randomblob(16))
 WHERE sent=0 AND sid IN (SELECT id FROM sessions WHERE state IN ('running','waiting'));
 PRAGMA user_version=2;`);
			}
			this.db.exec(`UPDATE notes SET delivery='uncertain' WHERE delivery='sending';
 UPDATE sessions SET state='interrupted' WHERE state IN ('running','waiting');`);
		});
	}
	atomic(fn: () => void) {
		this.db.exec("BEGIN IMMEDIATE");
		try {
			fn();
			this.db.exec("COMMIT");
		} catch (e) {
			this.db.exec("ROLLBACK");
			throw e;
		}
	}
	add(s: Session) {
		this.db
			.prepare(
				"INSERT INTO sessions(id,name,repo,cwd,base,state) VALUES(?,?,?,?,?,?)",
			)
			.run(s.id, s.name, s.repo, s.cwd, s.base, s.state);
	}
	list() {
		return this.db
			.prepare("SELECT * FROM sessions ORDER BY rowid DESC")
			.all() as Session[];
	}
	get(id: string) {
		const s = this.db.prepare("SELECT * FROM sessions WHERE id=?").get(id);
		if (!s) throw Error("セッションが見つかりません。");
		return s as Session;
	}
	state(id: string, state: Session["state"]) {
		this.db.prepare("UPDATE sessions SET state=? WHERE id=?").run(state, id);
	}
	log(id: string, kind: string, text: string) {
		this.db
			.prepare("INSERT INTO events(sid,kind,text,time) VALUES(?,?,?,?)")
			.run(id, kind, text, Date.now());
	}
	events(id: string, until = Number.MAX_SAFE_INTEGER) {
		return this.db
			.prepare(
				"SELECT * FROM events WHERE sid=? AND seq<=? ORDER BY seq DESC LIMIT 150",
			)
			.all(id, until)
			.reverse() as Entry[];
	}
	history(after = 0) {
		return this.db
			.prepare(
				"SELECT seq,sid,kind,substr(text,1,4096) text,time FROM events WHERE seq>? AND kind IN ('user','assistant','delta') ORDER BY seq DESC LIMIT 5000",
			)
			.all(after) as Entry[];
	}
	note(id: string, n: Comment) {
		this.db
			.prepare("INSERT INTO notes(id,sid,body) VALUES(?,?,?)")
			.run(randomUUID(), id, JSON.stringify(n));
	}
	notes(id: string): Note[] {
		return this.db
			.prepare("SELECT * FROM notes WHERE sid=? ORDER BY rowid")
			.all(id)
			.map((r) => ({
				...JSON.parse(String(r.body)),
				id: r.id,
				sid: id,
				sent: r.sent,
				delivery: r.delivery,
				retryToken: r.delivery === "uncertain" ? r.attempt : "",
			}));
	}
	beginReview(
		id: string,
		notes: Note[],
		confirmations: string[],
		rev: string,
		prompt: string,
	) {
		if (
			!notes.length ||
			notes.some((n) => n.sid !== id || n.target !== rev || n.sent)
		)
			throw Error("レビュー対象を確認してください。");
		const expected = notes
			.filter((n) => n.delivery === "uncertain")
			.map((n) => n.retryToken);
		if (
			expected.length !== confirmations.length ||
			expected.some((token) => !confirmations.includes(token))
		)
			throw Error(
				"前回の送信結果が不明です。履歴を確認し、再送を明示してください。",
			);
		this.atomic(() => {
			const claim = this.db.prepare(
				"UPDATE notes SET delivery='sending',attempt=? WHERE id=? AND sid=? AND sent=0 AND ((delivery='draft' AND attempt IS NULL) OR (delivery='uncertain' AND attempt=?))",
			);
			for (const n of notes) {
				if (claim.run(randomUUID(), n.id, id, n.retryToken).changes !== 1)
					throw Error("レビューは更新済みです。もう一度確認してください。");
			}
			this.point(id, rev, "Before");
			this.log(id, "user", prompt);
		});
	}
	finish(
		id: string,
		state: "completed" | "failed" | "interrupted",
		reviewIds: string[],
		error?: string,
	) {
		this.atomic(() => {
			const sent = state === "completed" ? Date.now() : 0;
			const update = this.db.prepare(
				"UPDATE notes SET delivery=?,sent=? WHERE sid=? AND id=? AND delivery='sending'",
			);
			for (const key of reviewIds) {
				const count = update.run(
					sent ? "sent" : "uncertain",
					sent,
					id,
					key,
				).changes;
				if (sent && count !== 1)
					throw Error("レビュー送信の確定に失敗しました。");
			}
			if (error) this.log(id, "error", error);
			this.state(id, state);
		});
	}
	points(id: string) {
		return this.db
			.prepare(
				"SELECT rev,label,time FROM points WHERE sid=? ORDER BY rowid DESC",
			)
			.all(id) as Point[];
	}
	point(id: string, rev: string, label: string) {
		this.db
			.prepare("INSERT INTO points VALUES(?,?,?,?)")
			.run(id, rev, label, Date.now());
	}
}
