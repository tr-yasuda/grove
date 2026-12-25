// Runs before npm ci. Keep this file independent of node_modules.
// Check source selection and SRI syntax here. npm ci verifies tarball contents.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

const groups = [
	"dependencies",
	"devDependencies",
	"optionalDependencies",
	"peerDependencies",
] as const;
type DependencyGroups = Partial<
	Record<(typeof groups)[number], Record<string, string>>
>;
type Manifest = DependencyGroups & {
	name: string;
	version: string;
	allowScripts: Record<string, boolean>;
};
type Package = DependencyGroups & {
	name?: string;
	version: string;
	integrity?: string;
	resolved?: string;
	link?: boolean;
	hasInstallScript?: boolean;
	inBundle?: boolean;
	bundleDependencies?: string[];
};
type Lock = { lockfileVersion: number; packages: Record<string, Package> };
const read = (path: string) => readFileSync(path, "utf8");
const manifest: Manifest = JSON.parse(read("package.json"));
const lock: Lock = JSON.parse(read("package-lock.json"));
const registry = "https://registry.npmjs.org/";
const permittedBuild = "node-pty@1.1.0";
const exact =
	/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/;
const packageName = /^(?:@[a-z0-9_-][a-z0-9._-]*\/)?[a-z0-9_-][a-z0-9._-]*$/i;
// npm ships these six packages inside the reviewed Oxide tarball. They have
// no independent fetch or SRI. npm ci verifies the parent tarball against this pin.
const oxidePath = "node_modules/@tailwindcss/oxide-wasm32-wasi";
const oxideIntegrity =
	"sha512-OJhFmlEfdzMr+avACdi40RPtnkW0B6hXyxL/8r+tnEHBWZji36CYRjEXrrvgBmaYsD3oEOBqwYFRKsYvzFe7Bw==";
const bundledVersions = new Map([
	["@emnapi/core", "1.11.3"],
	["@emnapi/runtime", "1.11.3"],
	["@emnapi/wasi-threads", "1.2.3"],
	["@napi-rs/wasm-runtime", "1.2.2"],
	["@tybys/wasm-util", "0.10.3"],
	["tslib", "2.8.1"],
]);
function checkOxideBundle(packages: Lock["packages"]) {
	const parent = packages[oxidePath];
	assert.equal(parent?.version, "4.3.5", "Review Oxide bundle version");
	assert.equal(parent.integrity, oxideIntegrity, "Review Oxide bundle SHA512");
	assert(
		Array.isArray(parent.bundleDependencies) &&
			isDeepStrictEqual(
				[...parent.bundleDependencies].sort(),
				[...bundledVersions.keys()].sort(),
			),
		"Unexpected Oxide bundleDependencies",
	);
	const approved = new Set<string>();
	for (const [name, version] of bundledVersions) {
		const path = `${oxidePath}/node_modules/${name}`;
		const entry = packages[path];
		assert(
			entry?.inBundle === true && entry.version === version,
			`Missing or changed Oxide bundle member: ${path}`,
		);
		for (const field of ["resolved", "link", "integrity", "hasInstallScript"]) {
			assert(
				!Object.hasOwn(entry, field),
				`Unexpected bundled override: ${field} on ${path}`,
			);
		}
		approved.add(path);
	}
	return approved;
}
function checkPackages() {
	assert.equal(lock.lockfileVersion, 3, "Use npm lockfile v3");
	const root = lock.packages[""];
	assert.equal(root.name, manifest.name);
	assert.equal(root.version, manifest.version);
	for (const group of groups) {
		const deps = manifest[group] ?? {};
		assert(
			isDeepStrictEqual(deps, root[group] ?? {}),
			`Lockfile root disagrees with ${group}`,
		);
		for (const [name, version] of Object.entries(deps)) {
			assert(
				typeof version === "string" && exact.test(version),
				`Expected exact version for ${name}`,
			);
			assert.equal(
				lock.packages[`node_modules/${name}`]?.version,
				version,
				`Direct version mismatch: ${name}`,
			);
		}
	}
	const bundledPaths = checkOxideBundle(lock.packages);
	const decisions = new Map<string, boolean>();
	for (const [path, pkg] of Object.entries(lock.packages)) {
		assert(
			!Object.hasOwn(pkg, "bundledDependencies") &&
				(path === oxidePath || !Object.hasOwn(pkg, "bundleDependencies")),
			`Unexpected bundle declaration: ${path}`,
		);
		assert(
			!Object.hasOwn(pkg, "inBundle") || bundledPaths.has(path),
			`Unexpected bundled package: ${path}`,
		);
		if (!path) continue;
		const names = path.slice("node_modules/".length).split("/node_modules/");
		const name = names.at(-1) ?? "";
		const base = name.split("/").at(-1);
		assert(
			path.startsWith("node_modules/") &&
				names.every((segment) => packageName.test(segment)) &&
				!pkg.link &&
				(!pkg.name || pkg.name === name),
			`Unexpected package path: ${path}`,
		);
		assert(
			typeof pkg.version === "string" && exact.test(pkg.version),
			`Unexpected version: ${path}`,
		);
		if (bundledPaths.has(path)) continue;
		assert.equal(
			pkg.resolved,
			`${registry}${name}/-/${base}-${pkg.version}.tgz`,
			`Unexpected registry tarball: ${path}`,
		);
		const digest = pkg.integrity?.match(/^sha512-([A-Za-z0-9+/]{86}==)$/)?.[1];
		assert(
			digest && Buffer.from(digest, "base64").toString("base64") === digest,
			`Missing or malformed SHA512 integrity: ${path}`,
		);
		if (pkg.hasInstallScript) {
			const key = `${name}@${pkg.version}`;
			decisions.set(key, key === permittedBuild);
		}
	}
	assert(
		decisions.has(permittedBuild),
		"Review PTY build version and update CI",
	);
	assert(
		isDeepStrictEqual(manifest.allowScripts, Object.fromEntries(decisions)),
		"Review allowScripts for every install script. Only the pinned PTY build may run.",
	);
}
function checkConfig() {
	const lines = read(".npmrc")
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line && !line.startsWith("#"));
	const policy = [
		`registry=${registry}`,
		"strict-ssl=true",
		"save-exact=true",
		"package-lock=true",
		"engine-strict=true",
		"min-release-age=7",
		"allow-git=none",
		"allow-remote=none",
		"allow-file=none",
		"allow-directory=none",
		"strict-allow-scripts=true",
		"allow-scripts-pin=true",
	];
	assert(
		isDeepStrictEqual(lines.sort(), policy.sort()),
		"Review .npmrc policy changes before installation",
	);
}
function checkActions() {
	// Deliberately support only plain block keys and single-line action refs.
	// Reject nonstandard forms instead of treating a partial YAML parser as safe.
	const workflows = readdirSync(".github/workflows").filter((name) =>
		/\.ya?ml$/i.test(name),
	);
	assert(workflows.length, "No workflows found");
	for (const name of workflows) {
		let actions = 0;
		for (const [index, line] of read(`.github/workflows/${name}`)
			.split(/\r?\n/)
			.entries()) {
			if (/^\s*#/.test(line)) continue;
			if (!/\buses\b/i.test(line) && !/\\(?:x|u|U)/.test(line)) continue;
			assert(
				/^\s*(?:-\s+)?uses:\s+(['"]?)[\w.-]+\/[\w.-]+(?:\/[\w.-]+)*@[0-9a-f]{40}\1(?:\s+#.*)?\s*$/i.test(
					line,
				),
				`${name}:${index + 1} use one full commit SHA per uses line`,
			);
			actions++;
		}
		assert(actions, `${name} has no pinned action references`);
	}
}
checkActions();
checkConfig();
checkPackages();
process.stdout.write(
	`Checked workflow pins, npm policy and ${Object.keys(lock.packages).length - 1} locked packages.\n`,
);
