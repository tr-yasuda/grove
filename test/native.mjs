import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import electron from "electron";
const scratch = mkdtempSync(join(tmpdir(), "grove-native-"));
const cwd = join(scratch, "repo");
try {
	mkdirSync(cwd);
	mkdirSync(join(scratch, "profile"));
	const git = (...args) => execFileSync("git", args, { cwd });
	git("init", "-q");
	writeFileSync(join(cwd, "main.ts"), "// base\n");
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
	for (const phase of ["run", "reopen"]) {
		execFileSync(electron, ["test/desktop.mjs", ...process.argv.slice(2)], {
			timeout: 60000,
			stdio: "inherit",
			env: {
				...process.env,
				PATH:
					join(import.meta.dirname, "fixtures") + delimiter + process.env.PATH,
				GROVE_TEST_DIR: scratch,
				GROVE_PHASE: phase,
				ADE_WORKTREES: join(scratch, "trees"),
				GROVE_FAKE: "1",
				SHELL: "/bin/sh",
			},
		});
	}
} finally {
	rmSync(scratch, { force: true, recursive: true });
}
