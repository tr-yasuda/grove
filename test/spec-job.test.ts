import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	mkdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { setTimeout as sleep } from "node:timers/promises";
import { Service } from "../src/service.ts";

// A local Gradle wrapper imitates a leader whose worker ignores TERM,
// closes inherited streams and writes as soon as the turn slot is free.
// Both scripts terminate after a bounded time even on regression.
test(
	"Finish must not release a cancelled job while its POSIX process group can still write",
	{
		skip: process.platform === "win32",
		timeout: 20000,
	},
	async (testContext) => {
		const dir = mkdtempSync(join(tmpdir(), "grove-interrupt-"));
		const repo = join(dir, "repo");
		mkdirSync(repo);
		process.env.ADE_WORKTREES = join(dir, "trees");
		const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
		git("init", "-q");
		// Keep the wrapper independent of any package enclosing the worktree.
		writeFileSync(
			join(repo, "package.json"),
			JSON.stringify({ type: "commonjs" }),
		);
		writeFileSync(join(repo, "build.gradle"), "");
		writeFileSync(
			join(repo, "gradlew"),
			`#!/usr/bin/env node
require("node:child_process").spawn(process.execPath,["worker.cjs"],{stdio:"ignore"})
setTimeout(()=>process.exit(),8000)
`,
			{ mode: 0o755 },
		);
		writeFileSync(
			join(repo, "worker.cjs"),
			`
const fs=require("node:fs")
process.on("SIGTERM",()=>{})
fs.writeFileSync("ready","")
setInterval(()=>{
 if(fs.existsSync("released")){
  fs.writeFileSync("late","")
  process.exit()
 }
},20)
setTimeout(()=>process.exit(),8000)
`,
		);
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
		const service = new Service(join(dir, "db"), () => {});
		const api = service.api;
		async function until(done: () => boolean) {
			const end = Date.now() + 7000;
			while (!done()) {
				assert(Date.now() < end, "local worker timed out");
				await sleep(20);
			}
		}
		testContext.onTestFinished(async () => {
			for (const task of service.tasks.values()) {
				task.cancelled = true;
				task.agent.close();
			}
			await until(() => service.tasks.size === 0);
			service.store.db.close();
			rmSync(dir, { recursive: true, force: true });
		});
		const s = await api.create(repo, "Build");
		const key = (await api.jobs(s.id))[0].key;
		api.run(s.id, "", [], key);
		assert.throws(() => api.run(s.id, "duplicate turn"));
		await until(() => existsSync(join(s.cwd, "ready")));
		api.interrupt(s.id);
		assert.throws(() => api.archive(s.id, true));
		await until(() => !service.tasks.has(s.id));
		assert.equal(service.store.get(s.id).state, "interrupted");
		writeFileSync(join(s.cwd, "released"), "");
		await sleep(400);
		assert.equal(existsSync(join(s.cwd, "late")), false);
	},
);
