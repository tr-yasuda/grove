// Benchmark launcher. Use a fresh isolated profile and throwaway repositories.
import { execFileSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import electron from "electron";

const root = process.env.BENCH_ROOT || join(import.meta.dirname, "..");
const { Service } = await import(pathToFileURL(join(root, "out/service.js")));
const size = Number(process.env.BENCH_FILES ?? 10000);
if (!Number.isSafeInteger(size) || size < 100 || size > 100000)
	throw Error("BENCH_FILES: 100..100000");
const tmp = mkdtempSync(join(tmpdir(), "grove-perf-"));
const searchOnly = process.env.BENCH_SEARCH_ONLY === "1";
for (const key of Object.keys(process.env)) {
	if (/^GIT_/i.test(key)) delete process.env[key];
}
const env = {
	...process.env,
	BENCH_ROOT: root,
	GROVE_BENCH: tmp,
	ADE_WORKTREES: join(tmp, "trees"),
	SHELL: "/bin/sh",
	PATH: join(tmp, "bin") + delimiter + process.env.PATH,
};
process.env.ADE_WORKTREES = env.ADE_WORKTREES;
function seed(n, files) {
	const cwd = join(tmp, n);
	mkdirSync(cwd);
	const git = (...args) => execFileSync("git", args, { cwd });
	git("init", "-q", "-b", "main");
	writeFileSync(join(cwd, "active.ts"), "export const original = true;\n");
	for (let i = 0; i < files; i++) {
		const group = join(cwd, "packages", String(Math.floor(i / 100)));
		if (i % 100 === 0) mkdirSync(group, { recursive: true });
		writeFileSync(join(group, `entry${i}.ts`), "export const id=1;\n");
	}
	if (files) writeFileSync(join(cwd, "large.ts"), large(false));
	git("add", ".");
	git(
		"-c",
		"user.name=Perf",
		"-c",
		"user.email=perf@example.org",
		"-c",
		"commit.gpgSign=false",
		"commit",
		"-qm",
		"base",
	);
	return cwd;
}
function large(changed) {
	return Array.from(
		{ length: 50000 },
		(_, i) =>
			`export const value${i} = ${changed && i % 500 === 200 ? -i : i};`,
	).join("\n");
}
try {
	const bin = join(tmp, "bin");
	mkdirSync(bin);
	copyFileSync(join(import.meta.dirname, "perf-agent.mjs"), join(bin, "codex"));
	chmodSync(join(bin, "codex"), 0o700);
	writeFileSync(join(bin, "package.json"), '{"type":"module"}');
	const profile = join(tmp, "profile");
	mkdirSync(profile);
	const runner = new Service(join(profile, "grove.sqlite"), () => {});
	const repo = seed("large", size),
		small = seed("small", 0);
	for (const name of searchOnly
		? ["Alpha"]
		: ["Charlie", "Delta", "Bravo", "Alpha"]) {
		const big = ["Bravo", "Alpha"].includes(name);
		const s = await runner.create(big ? repo : small, name);
		writeFileSync(join(s.cwd, "active.ts"), `export const ${name} = true;\n`);
		if (big) writeFileSync(join(s.cwd, "large.ts"), large(true));
		if (name === "Alpha")
			runner.store.atomic(() => {
				for (let n = 0; n < 10000; n++)
					runner.store.log(
						s.id,
						n % 2 ? "delta" : "user",
						`history${n} ${"word ".repeat(25)}`,
					);
			});
	}
	runner.store.db.close();
	for (const phase of ["first", "reopen"]) {
		const ms = Date.now();
		execFileSync(
			electron,
			[join(import.meta.dirname, "perf-window.mjs"), ...process.argv.slice(2)],
			{
				timeout: 300000,
				stdio: ["ignore", "inherit", "inherit"],
				env: { ...env, BENCH_PHASE: phase, BENCH_T0: String(ms) },
			},
		);
	}
	const data = JSON.parse(readFileSync(join(tmp, "result.json"), "utf8"));
	console.log(JSON.stringify({ files: size, searchOnly, ...data }, null, 2));
	// Preserve measurements for diagnosis, but never pass after a focus recovery.
	if (Object.keys(data).some((key) => key.endsWith("miss"))) {
		console.error("Search focus required intervention");
		process.exitCode = 1;
	}
} finally {
	rmSync(tmp, { recursive: true, force: true });
}
