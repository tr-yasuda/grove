import { test } from "vitest";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { availableJobs } from "../src/modules/build/jobs.ts";
import { LocalJob } from "../src/modules/build/LocalJob.ts";
import { indentation } from "../src/modules/editor/indentation.ts";

test("build commands are derived again at execution and never accept arbitrary arguments", async (context) => {
	const dir = mkdtempSync(join(tmpdir(), "grove-jobs-"));
	context.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	execFileSync("git", ["init", "-q"], { cwd: dir });
	const file = join(dir, "package.json");
	const project = (script: string) =>
		writeFileSync(
			file,
			JSON.stringify({
				scripts: {
					"test:unit": script,
					"--help": "echo untrusted",
					"a; b": "exit 1",
				},
			}),
		);
	project("echo one");
	writeFileSync(join(dir, "pom.xml"), "");
	writeFileSync(join(dir, "build.gradle.kts"), "");
	const jobs = await availableJobs(dir);
	assert.deepEqual(
		jobs.filter((j) => j.group === "npm").map((j) => j.command),
		["npm run test:unit"],
	);
	assert(jobs.some((j) => j.command === "mvn test"));
	assert(jobs.some((j) => j.command === "gradle build"));
	const job = jobs.find((j) => j.group === "npm");
	assert(job);
	project("echo changed");
	for (const key of [job.key, "npm run test:unit"])
		await assert.rejects(
			new LocalJob(dir, key, () => assert.fail()).run(),
			/変更/,
		);
	writeFileSync(file, "{");
	assert(!(await availableJobs(dir)).some((j) => j.group === "npm"));
});
test("EditorConfig scopes overrides to the file's ancestors", async (context) => {
	const dir = mkdtempSync(join(tmpdir(), "grove-indent-"));
	context.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(join(dir, "sub"));
	writeFileSync(
		join(dir, ".editorconfig"),
		"root = true\n[*]\nindent_style = space\nindent_size = 4\n",
	);
	writeFileSync(join(dir, "sub/.editorconfig"), "[*.ts]\nindent_size = 2\n");
	assert.deepEqual(await indentation(dir, "sub/a.ts"), {
		insertSpaces: true,
		tabSize: 2,
	});
	assert.deepEqual(await indentation(dir, "sub/a.js"), {
		insertSpaces: true,
		tabSize: 4,
	});
});
