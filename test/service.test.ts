import { afterAll, afterEach, test, vi } from "vitest";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import {
	mkdtempSync,
	accessSync,
	constants,
	readFileSync,
	writeFileSync,
	mkdirSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Service } from "../src/service.ts";

const root = mkdtempSync(join(tmpdir(), "grove-svc-"));
const repo = join(root, "repo");
const db = join(root, "app.sqlite");
const fixture = join(import.meta.dirname, "fixtures");
afterEach(() => {
	vi.restoreAllMocks();
});
afterAll(() => {
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});
const opts = { timeout: 30000, skip: process.platform === "win32" };
if (!opts.skip) {
	accessSync(join(fixture, "codex"), constants.X_OK);
	vi.stubEnv("PATH", fixture + delimiter + process.env.PATH);
	vi.stubEnv("GROVE_FAKE", "1");
	vi.stubEnv("ADE_WORKTREES", join(root, "worktrees"));
	mkdirSync(repo);
	const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
	git("init", "-q");
	writeFileSync(join(repo, "index.ts"), "// committed\n");
	git("add", ".");
	git(
		"-c",
		"user.name=Test",
		"-c",
		"user.email=test@example.org",
		"commit",
		"-qm",
		"base",
	);
	writeFileSync(join(repo, "index.ts"), "// local changes\n");
}

async function until(condition: () => boolean) {
	const end = Date.now() + 15000;
	while (!condition()) {
		if (Date.now() > end)
			throw new Error(`Timed out waiting for ${String(condition)}`);
		await sleep(10);
	}
}
const service = () => new Service(db, () => {});

test(
	"parallel turns, input, review, revision compare and reopen",
	opts,
	async () => {
		let app = service();
		const a = await app.api.create(repo, "A");
		const b = await app.api.create(repo, "B");
		assert.notEqual(a.cwd, b.cwd);
		app.api.run(a.id, "create file");
		app.api.run(b.id, "approval");
		assert.throws(() => app.api.run(a.id, "duplicate"));
		assert.throws(() => app.api.archive(a.id, true));
		await until(
			() => !app.tasks.has(a.id) && app.api.detail(b.id).asks.length === 1,
		);
		assert.equal(app.store.get(a.id).state, "completed");
		assert.equal(app.store.get(b.id).state, "waiting");
		const ask = () => app.api.detail(b.id).asks[0].id;
		assert.throws(() => app.api.answer(a.id, ask(), "accept"));
		app.api.answer(b.id, ask(), "decline");
		await until(() => app.api.detail(b.id).asks[0]?.kind === "input");
		const key = ask();
		app.api.answer(b.id, key, "one");
		assert.throws(() => app.api.answer(b.id, key, "duplicate"));
		app.api.answer(b.id, ask(), "two");
		await until(() => !app.tasks.has(b.id));
		assert.equal(app.store.get(b.id).state, "completed");
		assert.equal(
			(await app.api.inspect(b.id)).files.includes("hello.ts"),
			false,
		);
		const { rev } = await app.api.inspect(a.id);
		const [change] = await app.api.changes(a.id, a.base, rev);
		assert.equal(change.path, "hello.ts");
		const diff = await app.api.diff(
			a.id,
			a.base,
			rev,
			change.path,
			change.oldPath,
		);
		assert.equal(diff.before, "");
		assert.match(diff.after, /Hi/);
		const comment = {
			path: change.path,
			oldPath: change.oldPath,
			base: a.base,
			target: rev,
			side: "new" as const,
			start: 1,
			end: 1,
			code: diff.after,
			text: "Use Hello, world!",
		};
		app.api.note(a.id, comment);
		const note = app.api.detail(a.id).notes[0];
		app.store.db.close();
		app = service();
		assert.equal(app.store.get(a.id).thread, "fixture-thread");
		app.api.run(a.id, "", [note.id]);
		await until(() => !app.tasks.has(a.id));
		assert.equal(app.store.get(a.id).state, "completed");
		const updated = await app.api.inspect(a.id);
		const second = await app.api.diff(
			a.id,
			rev,
			updated.rev,
			change.path,
			change.oldPath,
		);
		assert.equal(second.before, diff.after);
		assert.match(second.after, /Hello, world!/);
		assert.equal(
			readFileSync(join(repo, "index.ts"), "utf8"),
			"// local changes\n",
		);
		app.api.rename(a.id, "Revision");
		app.api.archive(b.id, true);
		app.store.db.close();
		app = service();
		const history = app.api.detail(a.id);
		assert(history.notes[0].sent > 0);
		assert(
			history.events.some(
				(e) => e.kind === "user" && e.text.includes(note.text),
			),
		);
		assert(history.points.some((point) => point.rev === updated.rev));
		assert.equal(app.store.get(a.id).name, "Revision");
		assert.throws(() => app.api.run(b.id, "archived"));
		app.api.note(a.id, comment);
		const stale = app.api.detail(a.id).notes[1];
		app.api.run(a.id, "", [stale.id]);
		await until(() => !app.tasks.has(a.id));
		assert.equal(app.store.get(a.id).state, "failed");
		assert.equal(app.api.detail(a.id).notes[1].sent, 0);
		assert.equal((await app.api.inspect(a.id)).rev, updated.rev);
		app.store.db.close();
	},
);

test("interruption, provider crash and restart recovery", opts, async () => {
	let app = service();
	const { id } = await app.api.create(repo, "Recovery");
	app.api.run(id, "interrupt");
	await until(() => app.api.detail(id).events.some((e) => e.kind === "delta"));
	app.api.interrupt(id);
	await until(() => !app.tasks.has(id));
	assert.equal(app.store.get(id).state, "interrupted");
	app.api.run(id, "disconnect");
	await until(() => !app.tasks.has(id));
	assert.equal(app.store.get(id).state, "failed");
	for (const state of ["running", "waiting"] as const) {
		app.store.state(id, state);
		app.store.db.close();
		app = service();
		assert.equal(app.store.get(id).state, "interrupted");
		assert.equal(app.api.detail(id).asks.length, 0);
	}
	app.store.db.close();
});

test(
	"PTY starts in the session checkout and accepts shell input",
	opts,
	async () => {
		const { Shells } = await import("../src/modules/terminal/shell.ts");
		const { branchTip, info } = await import("../src/git.ts");
		const app = service();
		const s = await app.api.create(repo, "Terminal");
		const meta = await info(s.cwd);
		assert.equal((await branchTip(s.cwd, meta.branch)).hash, s.base);
		await assert.rejects(branchTip(s.cwd, "--all"));
		let log = "";
		const shells = new Shells(app.store, (id, data) => {
			if (id === s.id) log += data;
		});
		const prior = process.env.SHELL;
		vi.stubEnv("SHELL", "/bin/sh");
		try {
			await shells.attach(s.id, 90, 20);
			await shells.attach(s.id, 100, 30);
			shells.input(s.id, 'printf "GROVE[%s]\\n" "$PWD"\r');
			await until(() => log.includes(`GROVE[${s.cwd}]`));
			await shells.close();
			assert.match(log, /シェルが終了/);
			await assert.rejects(shells.attach(s.id, 90, 20), /終了/);
		} finally {
			await shells.close();
			app.store.db.close();
			vi.stubEnv("SHELL", prior);
		}
	},
);

test(
	"provider failure follows buffered output in the persistent log",
	opts,
	async () => {
		const app = service();
		try {
			const { id } = await app.api.create(repo, "Failure");
			app.api.run(id, "fail");
			await until(() => !app.tasks.has(id));
			assert.deepEqual(
				app.store.events(id).map((e) => e.kind),
				["user", "delta", "error"],
			);
		} finally {
			app.store.db.close();
		}
	},
);

test(
	"a transient stream storage error survives provider shutdown",
	opts,
	async () => {
		const app = service();
		try {
			const { id } = await app.api.create(repo, "Output");
			const log = app.store.log.bind(app.store);
			let injected = false;
			vi.spyOn(app.store, "log").mockImplementation(
				(sid: string, kind: string, text: string) => {
					if (kind === "delta" && !injected) {
						injected = true;
						throw Error("fixture storage write failed");
					}
					return log(sid, kind, text);
				},
			);
			app.api.run(id, "interrupt");
			await until(() => !app.tasks.has(id));
			assert(injected);
			assert.equal(app.store.get(id).state, "failed");
			const events = app.store.events(id);
			assert.deepEqual(
				events.map((e) => e.kind),
				["user", "delta", "error"],
			);
			assert.match(events[2].text, /fixture storage write failed/);
		} finally {
			app.store.db.close();
		}
	},
);

test(
	"cancellation immediately withdraws unanswered approvals before the provider exits",
	opts,
	async () => {
		const app = service();
		try {
			const { id } = await app.api.create(repo, "Cancel approval");
			app.api.run(id, "interrupt approval");
			await until(() => app.api.detail(id).asks.length === 1);
			const requestId = app.api.detail(id).asks[0].id;
			assert.equal(app.store.get(id).state, "waiting");
			app.api.interrupt(id);
			assert.deepEqual(app.api.detail(id).asks, []);
			assert.equal(app.store.get(id).state, "running");
			assert.throws(() => app.api.answer(id, requestId, "accept"));
			assert.throws(() => app.api.run(id, "new turn"));
			await until(() => !app.tasks.has(id));
			assert.equal(app.store.get(id).state, "interrupted");
		} finally {
			await app.shutdown();
			app.store.db.close();
		}
	},
);
test(
	"shutdown drains parallel turns and rejects new work before profile release",
	opts,
	async () => {
		const app = service();
		const sessions = await Promise.all(
			["stop", "wait"].map((name) => app.api.create(repo, name)),
		);
		for (const s of sessions) app.api.run(s.id, "interrupt");
		await until(() => sessions.every((s) => !!app.store.get(s.id).thread));
		const done = app.shutdown();
		await assert.rejects(app.api.create(repo, "late"), /終了中/);
		await done;
		for (const s of sessions) {
			assert.throws(() => app.api.run(s.id, "late"), /終了中/);
			assert.equal(app.store.get(s.id).state, "interrupted");
			assert(app.store.events(s.id).some((e) => e.text.includes("Working")));
			assert(app.store.points(s.id).some((p) => p.label === "After"));
		}
		assert.equal(app.tasks.size, 0);
		app.store.db.close();
	},
);
test(
	"history refresh only transfers new conversation entries and respects the index limit",
	opts,
	async () => {
		const app = service();
		try {
			const { id } = await app.api.create(repo, "history");
			app.store.atomic(() => {
				for (let n = 0; n < 10_010; n++)
					app.store.log(id, "delta", `event${n}`);
			});
			const all = app.api.history();
			assert.equal(all.length, 10_000);
			assert.equal(all.at(-1)?.text, "event10");
			const cursor = all[0].seq;
			assert.deepEqual(app.api.history(cursor), []);
			app.store.log(id, "command", "not a message");
			app.store.log(id, "user", "追加");
			assert.deepEqual(
				app.api.history(cursor).map((r) => r.text),
				["追加"],
			);
		} finally {
			app.store.db.close();
		}
	},
);
