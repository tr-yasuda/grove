import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "..");
const read = (name: string) => readFileSync(join(root, name), "utf8");
function fixture() {
	return {
		manifest: JSON.parse(read("package.json")),
		lock: JSON.parse(read("package-lock.json")),
		config: read(".npmrc"),
		workflow: read(".github/workflows/ci.yml"),
	};
}
function check(files: ReturnType<typeof fixture>) {
	const cwd = mkdtempSync(join(tmpdir(), "grove-policy-"));
	try {
		mkdirSync(join(cwd, ".github/workflows"), { recursive: true });
		writeFileSync(join(cwd, "package.json"), JSON.stringify(files.manifest));
		writeFileSync(join(cwd, "package-lock.json"), JSON.stringify(files.lock));
		writeFileSync(join(cwd, ".npmrc"), files.config);
		writeFileSync(join(cwd, ".github/workflows/ci.yml"), files.workflow);
		return spawnSync(
			process.execPath,
			[join(root, "scripts/supply-chain.ts")],
			{ cwd, encoding: "utf8" },
		);
	} finally {
		rmSync(cwd, { force: true, recursive: true });
	}
}
test("preflight works without node_modules", () => {
	const result = check(fixture());
	assert.equal(result.status, 0, result.stderr);
});
const oxidePath = "node_modules/@tailwindcss/oxide-wasm32-wasi";
const bundledTslib = `${oxidePath}/node_modules/tslib`;
const mutations: [
	string,
	RegExp,
	(files: ReturnType<typeof fixture>) => void,
][] = [
	[
		"substituted Oxide parent digest",
		/Oxide bundle SHA512/,
		({ lock }) => {
			lock.packages[oxidePath].integrity =
				lock.packages["node_modules/react"].integrity;
		},
	],
	[
		"changed Oxide parent version",
		/Oxide bundle version/,
		({ lock }) => {
			lock.packages[oxidePath].version = "4.3.6";
		},
	],
	[
		"missing Oxide parent",
		/Oxide bundle version/,
		({ lock }) => {
			delete lock.packages[oxidePath];
		},
	],
	[
		"duplicate bundle declaration",
		/Oxide bundleDependencies/,
		({ lock }) => {
			lock.packages[oxidePath].bundleDependencies.push("tslib");
		},
	],
	[
		"substituted bundle declaration",
		/Oxide bundleDependencies/,
		({ lock }) => {
			lock.packages[oxidePath].bundleDependencies[0] = "not-approved";
		},
	],
	[
		"another bundle owner",
		/Unexpected bundle declaration/,
		({ lock }) => {
			lock.packages["node_modules/react"].bundleDependencies = ["tslib"];
		},
	],
	[
		"misplaced bundled package",
		/Unexpected bundled package/,
		({ lock }) => {
			lock.packages["node_modules/react/node_modules/tslib"] =
				lock.packages[bundledTslib];
		},
	],
	[
		"extra bundled member",
		/Unexpected bundled package/,
		({ lock }) => {
			lock.packages[`${oxidePath}/node_modules/other`] =
				lock.packages[bundledTslib];
		},
	],
	[
		"missing bundle member",
		/Oxide bundle member/,
		({ lock }) => {
			delete lock.packages[bundledTslib];
		},
	],
	[
		"changed bundle member version",
		/Oxide bundle member/,
		({ lock }) => {
			lock.packages[bundledTslib].version = "2.9.0";
		},
	],
	[
		"non-boolean bundled flag",
		/Oxide bundle member/,
		({ lock }) => {
			lock.packages[bundledTslib].inBundle = "true";
		},
	],

	[
		"unpinned action",
		/commit SHA/,
		(f) => {
			f.workflow += "\n      - uses: actions/checkout@v6\n";
		},
	],
	[
		"inline tag",
		/commit SHA/,
		(f) => {
			f.workflow += "\n      - {uses: actions/checkout@v5}\n";
		},
	],
	[
		"noncanonical source",
		/registry tarball/,
		(f) => {
			f.lock.packages["node_modules/react"].resolved += "?mirror=true";
		},
	],
	[
		"registry override",
		/npmrc/,
		(f) => {
			f.config += "\n@types:registry=https://invalid.example/\n";
		},
	],
	[
		"missing digest",
		/SHA512/,
		(f) => {
			delete f.lock.packages["node_modules/react"].integrity;
		},
	],
	[
		"truncated digest",
		/SHA512/,
		(f) => {
			f.lock.packages["node_modules/react"].integrity = "sha512-AA==";
		},
	],
	[
		"unreviewed script",
		/allowScripts/,
		(f) => {
			f.lock.packages["node_modules/react"].hasInstallScript = true;
		},
	],
	[
		"extra install grant",
		/allowScripts/,
		(f) => {
			f.manifest.allowScripts["*"] = true;
		},
	],
	[
		"range in both manifests",
		/exact version/,
		(f) => {
			f.manifest.dependencies.react = f.lock.packages[""].dependencies.react =
				"^19.0.0";
		},
	],
	[
		"changed direct resolution",
		/Direct version mismatch/,
		(f) => {
			f.lock.packages["node_modules/react"].version = "1.0.0";
		},
	],
	[
		"lockfile drift",
		/Lockfile root/,
		(f) => {
			delete f.lock.packages[""].devDependencies.vite;
		},
	],
];
for (const [field, value] of Object.entries({
	resolved: "https://invalid.example/tslib.tgz",
	link: false,
	integrity: null,
	hasInstallScript: true,
})) {
	mutations.push([
		`bundled ${field} override`,
		/Unexpected bundled override/,
		({ lock }) => {
			lock.packages[bundledTslib][field] = value;
		},
	]);
}
for (const [label, reason, mutate] of mutations) {
	test(`preflight rejects ${label}`, () => {
		const files = fixture();
		mutate(files);
		const result = check(files);
		assert.equal(result.status, 1);
		assert.match(result.stderr, reason);
	});
}
