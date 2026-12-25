import { test, afterAll, vi, expect } from "vitest";
import assert from "node:assert/strict";
import {
	accessSync,
	constants,
	mkdtempSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { Codex, type AgentEvent } from "../src/codex.ts";

const cwd = mkdtempSync(join(tmpdir(), "grove-codex-"));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));
if (process.platform !== "win32")
	accessSync(join(import.meta.dirname, "fixtures", "codex"), constants.X_OK);
process.env.PATH =
	join(import.meta.dirname, "fixtures") + delimiter + process.env.PATH;
process.env.GROVE_FAKE = "1";
const opts = { timeout: 6000, skip: process.platform === "win32" };
function noop() {}

test("start, stream once, persist thread ID, resume", opts, async () => {
	let thread: string | undefined;
	const events: AgentEvent[] = [];
	const start = new Codex(
		cwd,
		(e) => events.push(e),
		(id) => {
			thread = id;
		},
	);
	await start.run("create file");
	assert.equal(thread, "fixture-thread");
	assert.equal(
		events
			.filter((e) => e.kind === "delta")
			.map((e) => e.text)
			.join("")
			.trim(),
		"Working…\n\nCreated hello.ts",
	);
	assert(events.some((e) => e.kind === "file" && e.text.includes("hello.ts")));
	assert.match(readFileSync(join(cwd, "hello.ts"), "utf8"), /Hi/);
	await new Codex(cwd, noop, noop).run("fix", thread);
	assert.match(readFileSync(join(cwd, "hello.ts"), "utf8"), /Hello, world!/);
});

test(
	"decline, reject invalid and stale choices, map multi-question requests",
	opts,
	async () => {
		const inputs = ["one", "two"];
		const agent = new Codex(
			cwd,
			(e) => {
				if (!e.id) return;
				const id = e.id;
				if (e.kind === "approval") {
					assert.deepEqual(e.options, ["decline", "accept"]);
					assert.throws(() => agent.answer(id, "acceptForSession"));
					agent.answer(id, "decline");
					assert.throws(() => agent.answer(id, "accept"));
				}
				if (e.kind === "input") agent.answer(id, inputs.shift() ?? "");
			},
			noop,
		);
		await agent.run("approval");
		assert.equal(inputs.length, 0);
	},
);

test(
	"only a confirmed turn can prompt, complete or supply patch context",
	opts,
	async () => {
		const approvals: string[] = [];
		const agent = new Codex(
			cwd,
			(event) => {
				assert.notEqual(event.kind, "input");
				if (event.kind !== "approval") return;
				assert(event.id);
				approvals.push(event.text);
				if (approvals.length === 1) assert.match(event.text, /early valid/);
				else {
					assert.doesNotMatch(event.text, /foreign/);
					assert(!event.options?.includes("accept"));
				}
				agent.answer(event.id, "decline");
			},
			noop,
		);
		await agent.run("isolation");
		assert.equal(approvals.length, 2);
	},
);

test(
	"a terminal start response flushes only matching early activity before one success",
	opts,
	async () => {
		const log: string[] = [];
		const agent = new Codex(
			cwd,
			(event) => log.push(`${event.kind}:${event.text}`),
			noop,
		);
		await agent.run("already completed", undefined, {
			prepare: async () => noop,
			success: () => log.push("committed"),
		});
		assert.deepEqual(log, ["delta:届いた", "delta:\n\n", "committed"]);
	},
);

test(
	"handshake responses cannot skip or repeat initialization",
	opts,
	async () => {
		for (const [mode, expected] of [
			["early thread", /初期化前/],
			["duplicate initialize", /初期化応答が重複/],
		] as const) {
			process.env.GROVE_FIXTURE_HANDSHAKE = mode;
			try {
				let prepared = false;
				await assert.rejects(
					new Codex(cwd, noop, noop).run("unused", undefined, {
						prepare: async () => {
							prepared = true;
							return noop;
						},
						success: noop,
					}),
					expected,
				);
				assert.equal(prepared, false);
			} finally {
				delete process.env.GROVE_FIXTURE_HANDSHAKE;
			}
		}
	},
);

test(
	"a repeated turn/start response cannot masquerade as completion",
	opts,
	async () => {
		await assert.rejects(
			new Codex(cwd, noop, noop).run("duplicate turn response"),
			/ターン応答が重複/,
		);
	},
);

test("unknown methods do not implicitly grant access", opts, async () => {
	const events: AgentEvent[] = [];
	await new Codex(cwd, (e) => events.push(e), noop).run("unsupported");
	assert(events.some((e) => e.kind === "warning"));
});

test("interrupt request reaches the active turn", opts, async () => {
	const agent = new Codex(
		cwd,
		(e) => {
			if (e.kind === "delta") agent.interrupt();
		},
		noop,
	);
	await assert.rejects(agent.run("interrupt"), { name: "AbortError" });
});

test(
	"turn failure, transport failure and RPC failure are distinct",
	opts,
	async () => {
		await assert.rejects(
			new Codex(cwd, noop, noop).run("fail"),
			/実行に失敗しました（failed）/,
		);
		await assert.rejects(
			new Codex(cwd, noop, noop).run("disconnect"),
			/予期せず終了しました（7）/,
		);
		await assert.rejects(new Codex(cwd, noop, noop).run("error"), /Bad turn/);
	},
);

test(
	"patch context, temporary permissions and withdrawn approvals",
	opts,
	async () => {
		let count = 0;
		let stale = "";
		const agent = new Codex(
			cwd,
			(e) => {
				if (e.kind === "approval" && e.id) {
					if (++count === 1) assert.match(e.text, /new line/);
					if (count <= 2) agent.answer(e.id, "accept");
					else stale = e.id;
				}
				if (e.kind === "resolved") {
					assert.equal(e.id, stale);
					assert.throws(() => agent.answer(stale, "accept"));
					count++;
				}
			},
			noop,
		);
		await agent.run("permission");
		assert.equal(count, 4);
	},
);

test(
	"file approvals are bound to the latest patch and invalidate the old prompt",
	opts,
	async () => {
		const seen: string[] = [];
		let revoked = false;
		const agent = new Codex(
			cwd,
			(event) => {
				if (event.kind === "resolved") {
					assert.equal(event.id, seen[0]);
					assert.throws(() => agent.answer(seen[0], "accept"));
					revoked = true;
				}
				if (event.kind !== "approval") return;
				assert(event.id);
				seen.push(event.id);
				if (seen.length === 1) {
					assert.match(event.text, /before prompt/);
					assert.doesNotMatch(event.text, /initial/);
				} else {
					assert(revoked);
					assert.notEqual(event.id, seen[0]);
					assert.match(event.text, /after prompt/);
					assert.throws(() => agent.answer(seen[0], "accept"));
					agent.answer(event.id, "accept");
				}
			},
			noop,
		);
		await agent.run("patch updates");
		assert.equal(seen.length, 2);
	},
);

test(
	"a repeated pending RPC id fails closed instead of presenting conflicting commands",
	opts,
	async () => {
		const approvals: AgentEvent[] = [];
		const agent = new Codex(
			cwd,
			(event) => {
				if (event.kind === "approval") approvals.push(event);
			},
			noop,
		);
		await assert.rejects(agent.run("duplicate requests"), /重複/);
		assert.equal(approvals.length, 1);
		const promptId = approvals[0].id;
		assert(promptId);
		assert.throws(() => agent.answer(promptId, "accept"));
	},
);

test(
	"a descendant holding stdio cannot stall a completed turn",
	opts,
	async () => {
		const acknowledgeCompletion = vi.fn<() => void>();
		await new Codex(cwd, noop, noop).run("pipe-success", undefined, {
			prepare: async () => noop,
			success: acknowledgeCompletion,
		});
		expect(acknowledgeCompletion).toHaveBeenCalledOnce();
	},
);
test(
	"unexpected exit is reported even with inherited pipes",
	opts,
	async () => {
		await assert.rejects(new Codex(cwd, noop, noop).run("pipe-crash"), /23/);
	},
);

test(
	"invalid UTF-8 cannot silently change agent output or confirm completion",
	opts,
	async () => {
		const events: AgentEvent[] = [];
		await assert.rejects(
			new Codex(cwd, (event) => events.push(event), noop).run("invalid utf8"),
			/UTF-8/,
		);
		assert.deepEqual(events, []);
	},
);
test(
	"an oversized unterminated frame fails without waiting for the server to close",
	opts,
	async () => {
		const agent = new Codex(cwd, noop, noop);
		try {
			await assert.rejects(agent.run("excessive frame"), /上限/);
		} finally {
			agent.close();
		}
	},
);
test(
	"a final completion frame without LF still counts at EOF",
	opts,
	async () => {
		const acknowledgeCompletion = vi.fn<() => void>();
		await new Codex(cwd, noop, noop).run("final without newline", undefined, {
			prepare: async () => noop,
			success: acknowledgeCompletion,
		});
		expect(acknowledgeCompletion).toHaveBeenCalledOnce();
	},
);
