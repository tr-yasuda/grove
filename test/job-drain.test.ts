import assert from "node:assert/strict";
import {
	existsSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
	mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { setTimeout as sleep } from "node:timers/promises";
import { LocalJob } from "../src/modules/build/LocalJob.ts";
import { jobs } from "../src/modules/build/jobs.ts";

// The background process owns another process group. It deliberately retains
// the wrapper's output pipes, but it never writes to the checkout after ready.
test.for(["interrupt", "complete"] as const)(
	"drain inherited pipes without killing a detached process on %s",
	{
		skip: process.platform === "win32",
		timeout: 15_000,
	},
	async (action, context) => {
		const directory = mkdtempSync(join(tmpdir(), "grove-inherited-"));
		const checkout = join(directory, "checkout");
		mkdirSync(checkout);
		context.onTestFinished(() =>
			rmSync(directory, { recursive: true, force: true }),
		);
		// The extensionless wrapper uses CommonJS even under an ESM TMPDIR.
		writeFileSync(
			join(checkout, "package.json"),
			JSON.stringify({ type: "commonjs" }),
		);
		writeFileSync(join(checkout, "build.gradle"), "");
		writeFileSync(
			join(checkout, "gradlew"),
			`#!/usr/bin/env node
require("node:child_process").spawn(process.execPath, ["helper.cjs"], {
 detached:true, stdio:["ignore","inherit","inherit"]
}).unref();
process.stdout.write("wrapper ready\\n");
${action === "interrupt" ? "setTimeout(()=>process.exit(),10000);" : ""}
`,
			{ mode: 0o755 },
		);
		writeFileSync(
			join(checkout, "helper.cjs"),
			`
const fs=require("node:fs");
fs.writeFileSync("../ready","");
setInterval(()=>{ if(!fs.existsSync("../ready")) process.exit();
 if(fs.existsSync("../ping")){ fs.writeFileSync("../pong","");process.exit(); } },50);
setTimeout(()=>{fs.writeFileSync("../timed-out","");process.exit()},8000);
`,
		);
		const [definition] = await jobs(checkout);
		let output = "";
		const job = new LocalJob(checkout, definition.key, (kind, text) => {
			if (kind === "output") output += text;
		});
		const execution = job.run();
		const done =
			action === "interrupt"
				? assert.rejects(execution, { name: "AbortError" })
				: execution;
		async function waitFor(marker: string) {
			const deadline = Date.now() + 5_000;
			while (!existsSync(join(directory, marker))) {
				assert(
					Date.now() < deadline,
					`missing detached helper marker: ${marker}`,
				);
				await sleep(20);
			}
		}
		await waitFor("ready");
		if (action === "interrupt") job.interrupt();
		await done;
		assert.match(output, /wrapper ready/);
		if (action === "complete") assert.match(output, /終了コード 0/);
		assert.equal(existsSync(join(directory, "timed-out")), false);
		writeFileSync(join(directory, "ping"), "");
		await waitFor("pong");
	},
);
