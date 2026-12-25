// Node 24, Java 21 and curl. Keep artifacts outside the working tree.
import { logger } from "../src/platform/logger.ts";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	mkdtempSync,
	rmSync,
	readFileSync,
	writeFileSync,
	copyFileSync,
} from "node:fs";
import { phases } from "../src/modules/sessions/lifecycle.ts";
import { Store } from "../src/store.ts";

const tmp = mkdtempSync(join(tmpdir(), "grove-tlc-"));
// TLC 2.19, cross-checked against https://cap-os.dev/trusted-build-inputs
const digest =
	"936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const url =
	"https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar";
const jar = join(tmp, "tla2tools.jar");

function run(fault: string, violation?: string, model = "Sessions") {
	const source = readFileSync(
		join(import.meta.dirname, `${model}.cfg`),
		"utf8",
	);
	const config = source.replace('Fault = "none"', `Fault = "${fault}"`);
	writeFileSync(join(tmp, `${model}.cfg`), config);
	const args = [
		"-Xmx512m",
		"-XX:+UseParallelGC",
		"-cp",
		jar,
		"tlc2.TLC",
		"-workers",
		"1",
		"-fp",
		"0",
	];
	if (model === "Sessions" && !violation)
		args.push("-dump", "dot", "states.dot");
	const result = spawnSync("java", [...args, model], {
		cwd: tmp,
		encoding: "utf8",
		timeout: 90000,
	});
	if (result.error) throw result.error;
	const output = result.stdout + result.stderr;
	if (violation) {
		if (
			result.status !== 12 ||
			!output.includes(`Invariant ${violation} is violated.`)
		)
			throw Error(
				`${fault} did not produce expected counterexample:\n${output}`,
			);
		logger.info(`Detected ${fault} → ${violation}`);
	} else {
		if (
			result.status !== 0 ||
			!output.includes("Model checking completed. No error has been found.")
		)
			throw Error(output);
		logger.info(
			model,
			output
				.split("\n")
				.filter(
					(line) =>
						line.includes("states generated") || line.includes("depth of"),
				)
				.join("\n"),
		);
	}
}

// Every offline -> online edge in the TLC graph is a recovery step. Read
// expected phases from its target, without duplicating the recovery algorithm.
type RecoveryNode = { phase: string[]; archived: number[]; online: boolean };
function replay() {
	const nodes = new Map<string, RecoveryNode>(),
		edges: string[][] = [];
	for (const line of readFileSync(join(tmp, "states.dot"), "utf8").split(
		"\n",
	)) {
		const edge = line.match(/^(-?\d+) -> (-?\d+)/);
		if (edge) {
			edges.push(edge.slice(1));
			continue;
		}
		const node = line.match(/^(-?\d+) \[label="(.*)"(?:,style|\])/);
		if (!node) continue;
		const label = node[2].replaceAll('\\"', '"');
		const phase = label.match(/phase = <<"(\w+)", "(\w+)">>/);
		const archived = label.match(/archived = \{([^}]*)\}/);
		const online = label.match(/online = (TRUE|FALSE)/);
		assert(phase && archived && online, "TLC state format changed");
		nodes.set(node[1], {
			phase: phase.slice(1),
			archived: archived[1].split(", ").map(Number),
			online: online[1] === "TRUE",
		});
	}
	const scenarios = new Map<string, [RecoveryNode, RecoveryNode]>();
	for (const [a, b] of edges) {
		const src = nodes.get(a),
			dst = nodes.get(b);
		assert(src && dst, "Unresolved TLC edge");
		if (!src.online && dst.online)
			scenarios.set(JSON.stringify([src, dst]), [src, dst]);
	}
	// Require both absent, 4 archival-eligible phases with either archive
	// flag, and 2 active phases for each session.
	assert.equal(
		scenarios.size,
		11 * 11,
		"Unexpected coverage of persisted session pairs",
	);
	const path = join(tmp, "replay.sqlite");
	const before = new Store(path),
		expected: { id: string; state: string; archived: number }[] = [];
	before.atomic(() => {
		let n = 0;
		for (const [src, dst] of scenarios.values()) {
			n++;
			for (const [i, state] of src.phase.entries()) {
				if (state === "absent") {
					assert.equal(dst.phase[i], "absent");
					continue;
				}
				const id = `${n}-${i}`;
				const phase = phases.find((p) => p === state);
				assert(phase, "Unknown session phase");
				before.add({
					id,
					name: id,
					repo: "test",
					cwd: id,
					base: "HEAD",
					state: phase,
					archived: Number(src.archived.includes(i + 1)),
				});
				expected.push({
					id,
					state: dst.phase[i],
					archived: Number(dst.archived.includes(i + 1)),
				});
			}
		}
	});
	before.db.close();
	const after = new Store(path);
	assert.equal(after.list().length, expected.length);
	for (const { id, state, archived } of expected) {
		const row = after.get(id);
		assert.equal(row.state, state);
		assert.equal(row.archived, archived);
		assert.equal(row.cwd, id);
	}
	after.db.close();
	logger.info(
		"SQLite recovery matched " +
			scenarios.size +
			" TLC scenarios (" +
			expected.length +
			" rows)",
	);
}

try {
	if (process.env.TLA2TOOLS_JAR)
		copyFileSync(resolve(process.env.TLA2TOOLS_JAR), jar);
	else
		execFileSync(
			"curl",
			[
				"--proto",
				"=https",
				"--proto-redir",
				"=https",
				"-fsSL",
				"--retry",
				"2",
				"--max-time",
				"90",
				"-o",
				jar,
				url,
			],
			{ stdio: "inherit" },
		);
	assert.equal(
		createHash("sha256").update(readFileSync(jar)).digest("hex"),
		digest,
		"Unexpected TLC binary",
	);
	copyFileSync(
		join(import.meta.dirname, "Sessions.tla"),
		join(tmp, "Sessions.tla"),
	);
	run("none");
	replay();
	for (const [fault, violation] of Object.entries({
		share: "UniqueWorktree",
		duplicate: "OneTurn",
		foreign: "NoForeignOrStaleReply",
		replay: "NoForeignOrStaleReply",
		skipRecovery: "Consistent",
	}))
		run(fault, violation);
	for (const [model, faults] of Object.entries({
		Reviews: {
			lateStart: "Cancellation",
			stale: "ExactTarget",
			unconfirmed: "FreshConsent",
			splitCommit: "AtomicDelivery",
			forget: "AtomicDelivery",
		},
		Permissions: {
			unavailable: "OnlyOffered",
			escalation: "NoExcess",
			sticky: "TurnOnly",
		},
	})) {
		copyFileSync(
			join(import.meta.dirname, `${model}.tla`),
			join(tmp, `${model}.tla`),
		);
		run("none", undefined, model);
		for (const [fault, invariant] of Object.entries(faults))
			run(fault, invariant, model);
	}
} finally {
	rmSync(tmp, { recursive: true, force: true });
}
