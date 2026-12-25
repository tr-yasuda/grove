import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { acquireProfile } from "../src/persistence/lease.ts";
test(
	"second writer cannot run recovery until profile owner exits",
	{
		timeout: 10000,
	},
	async () => {
		const dir = mkdtempSync(join(tmpdir(), "grove-lock-"));
		const path = join(dir, "lock");
		const child = spawn(process.execPath, [
			"--input-type=module",
			"-e",
			`import {acquireProfile} from './src/persistence/lease.ts';const release=acquireProfile(process.argv[1]);process.stdout.write(String(!!release)+"\\n");setInterval(()=>{},10000)`,
			path,
		]);
		try {
			const [line] = await once(child.stdout, "data");
			assert.equal(String(line).trim(), "true");
			assert.equal(acquireProfile(path), undefined);
			const closed = once(child, "close");
			child.kill("SIGKILL");
			await closed;
			const release = acquireProfile(path);
			assert(release);
			release();
		} finally {
			child.kill();
			rmSync(dir, { recursive: true, force: true });
		}
	},
);
