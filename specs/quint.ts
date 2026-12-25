import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	advance,
	phases,
	sessionEvents,
} from "../src/modules/sessions/lifecycle.ts";
import { Store } from "../src/store.ts";

import { logger } from "../src/platform/logger.ts";
const quint = (...args: string[]) =>
	execFileSync(
		process.execPath,
		["node_modules/@informalsystems/quint/dist/src/cli.js", ...args],
		{ encoding: "utf8" },
	);
const spec = "specs/Lifecycle.qnt";
logger.info(quint("typecheck", spec));
logger.info(
	quint(
		"run",
		spec,
		"--backend=typescript",
		"--invariant=safe",
		"--max-steps=30",
		"--max-samples=100",
		"--seed=42",
		"--verbosity=1",
	),
);
const transitions = phases.flatMap((phase, s) =>
	sessionEvents.map((event, a) => ({ phase, event, s, a })),
);
assert.equal(transitions.length, 48);
const outputs = quint(
	"repl",
	"-q",
	"--backend=typescript",
	"-r",
	`${spec}::Lifecycle`,
	...transitions.map(({ s, a }) => `advance(${s}, ${a})`),
)
	.trim()
	.split(/\r?\n/);
assert.equal(outputs.length, transitions.length);
const scratch = mkdtempSync(join(tmpdir(), "grove-spec-"));
try {
	const database = join(scratch, "sessions.db");
	const initial = new Store(database);
	let proof = readFileSync("specs/Grove.lean", "utf8");
	for (const [index, { phase, event, s, a }] of transitions.entries()) {
		const result = outputs[index];
		assert.match(result, /^[0-5]$/);
		const expected = phases[Number(result)];
		assert.equal(advance(phase, event), expected, `${phase} / ${event}`);
		proof += `\nexample : nextState ${s} ${a} = ${result} := rfl\n`;
		const id = String(index);
		initial.add({
			id,
			name: id,
			cwd: id,
			base: "base",
			repo: "project",
			state: phase,
			archived: 0,
		});
		if (event !== "restart") {
			initial.transition(id, event);
			assert.equal(initial.get(id).state, expected);
		}
	}
	initial.db.close();
	const recovered = new Store(database);
	for (const [index, { event }] of transitions.entries()) {
		if (event === "restart")
			assert.equal(
				recovered.get(String(index)).state,
				phases[Number(outputs[index])],
			);
	}
	recovered.db.close();
	const agreement = join(scratch, "Agreement.lean");
	writeFileSync(agreement, proof);
	const version = readFileSync("lean-toolchain", "utf8")
		.trim()
		.split(":v")
		.at(-1);
	assert.ok(
		execFileSync("lean", ["--version"], { encoding: "utf8" }).includes(
			`version ${version},`,
		),
	);
	execFileSync("lean", ["-DwarningAsError=true", agreement], {
		stdio: "inherit",
	});
	logger.info(
		"48 transitions agree across Quint, Lean 4, TypeScript and SQLite (including restart).",
	);
} finally {
	rmSync(scratch, { recursive: true, force: true });
}
