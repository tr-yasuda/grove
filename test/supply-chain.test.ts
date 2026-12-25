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
import { test } from "vitest";
import { parse } from "yaml";

const root = join(import.meta.dirname, "..");
const read = (name: string) => readFileSync(join(root, name), "utf8");
const preflight = join(root, "scripts/supply-chain.ts");
const workflow = ".github/workflows/ci.yml";

function bootstrap(overrides: Record<string, string> = {}) {
	const cwd = mkdtempSync(join(tmpdir(), "grove-bootstrap-"));
	try {
		mkdirSync(join(cwd, ".github/workflows"), { recursive: true });
		for (const path of new Set([
			workflow,
			"package.json",
			...Object.keys(overrides),
		]))
			writeFileSync(join(cwd, path), overrides[path] ?? read(path));
		return spawnSync(process.execPath, [preflight], { cwd, encoding: "utf8" });
	} finally {
		rmSync(cwd, { force: true, recursive: true });
	}
}

test("repository pins are verifiable before installing dependencies", () => {
	const result = bootstrap();
	assert.equal(result.status, 0, result.stderr);
});
test.each([
	["      - uses: actions/checkout@v6"],
	["      - {uses: actions/checkout@v5}"],
])("rejects mutable action reference %s", (line) => {
	assert.match(
		bootstrap({ [workflow]: read(workflow) + "\n" + line }).stderr,
		/commit SHA/,
	);
});
test("rejects a registry override", () => {
	assert.match(
		bootstrap({
			".npmrc": "@types:registry=https://invalid.example/\n",
		}).stderr,
		/registry configuration/,
	);
});
test("checks the package manager digest before letting Corepack fetch it", () => {
	const manifest = JSON.parse(read("package.json"));
	manifest.packageManager = "pnpm@" + manifest.engines.pnpm;
	assert.match(
		bootstrap({ "package.json": JSON.stringify(manifest) }).stderr,
		/SHA512/,
	);
});
test.each([
	"^19.0.0",
	"file:../other",
	"git+https://example.invalid/lib.git",
	"https://example.invalid/a.tgz",
])("rejects non-exact dependency %s", (version) => {
	const manifest = JSON.parse(read("package.json"));
	manifest.dependencies.react = version;
	assert.match(
		bootstrap({ "package.json": JSON.stringify(manifest) }).stderr,
		/exact version/,
	);
});

const settings = parse(read("pnpm-workspace.yaml"));
const lock = parse(read("pnpm-lock.yaml"));
test("pnpm uses the HTTPS registry without scoped redirects", () => {
	assert.equal(settings.registry, "https://registry.npmjs.org/");
	assert.equal(settings.strictSsl, true);
	assert.equal(settings.registries, undefined);
});
test("pnpm enforces seven days of maturity with no age exemptions", () => {
	assert.equal(settings.minimumReleaseAge, 7 * 24 * 60);
	assert.equal(settings.minimumReleaseAgeStrict, true);
	assert.equal(settings.minimumReleaseAgeIgnoreMissingTime, false);
	assert.equal(settings.minimumReleaseAgeExclude, undefined);
});
test.each([
	"blockExoticSubdeps",
	"strictDepBuilds",
	"verifyStoreIntegrity",
	"strictStorePkgContentCheck",
	"ignorePnpmfile",
	"saveExact",
	"engineStrict",
])("requires pnpm protection %s", (protection) => {
	assert.equal(settings[protection], true);
});
test("blocks unapproved builds and implicit installs", () => {
	assert.equal(settings.dangerouslyAllowAllBuilds, undefined);
	assert.equal(settings.verifyDepsBeforeRun, "error");
	assert.equal(settings.pmOnFail, "error");
	assert.deepEqual(
		Object.keys(settings.allowBuilds).filter(
			(name) => settings.allowBuilds[name],
		),
		["node-pty@1.1.0"],
	);
	assert.equal(
		lock.packages["node-pty@1.1.0"].resolution.integrity,
		"sha512-20JqtutY6JPXTUnL0ij1uad7Qe1baT46lyolh2sSENDd4sTzKZ4nmAFkeAARDKwmlLjPx6XKRlwRUxwjOy+lUg==",
	);
});
test("only the reviewed Quint dependency can bypass provenance downgrade checks", () => {
	assert.equal(settings.trustLockfile, false);
	assert.equal(settings.trustPolicy, "no-downgrade");
	assert.equal(settings.trustPolicyIgnoreAfter, undefined);
	const endpoint = "@octokit/endpoint@9.0.6";
	assert.deepEqual(settings.trustPolicyExclude, [endpoint]);
	assert.equal(
		lock.packages[endpoint].resolution.integrity,
		"sha512-H1fNTMA57HbkFESSt3Y9+FBICv+0jFceJFPWDePYlR/iMGrwM5ph+Dd4XRQs+8X+PUFURLQgX9ChPfhJ/1uNQw==",
	);
});
test("all registry artifacts have SHA-512 integrity and no alternate source", () => {
	assert.ok(Object.keys(lock.packages).length);
	for (const name of Object.keys(lock.packages)) {
		const resolution = lock.packages[name].resolution;
		assert.deepEqual(Object.keys(resolution), ["integrity"], name);
		assert.match(resolution.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/, name);
	}
});
test("pnpm itself rejects a stale frozen lock without running scripts", () => {
	const cwd = mkdtempSync(join(tmpdir(), "grove-frozen-"));
	try {
		for (const path of ["pnpm-workspace.yaml", "pnpm-lock.yaml"])
			writeFileSync(join(cwd, path), read(path));
		const manifest = JSON.parse(read("package.json"));
		manifest.dependencies.react = "0.0.0";
		manifest.scripts.preinstall = 'node -e "process.exit(42)"';
		writeFileSync(join(cwd, "package.json"), JSON.stringify(manifest));
		const result = spawnSync(
			"pnpm",
			["install", "--offline", "--frozen-lockfile", "--ignore-scripts"],
			{
				cwd,
				env: { ...process.env, COREPACK_ENABLE_NETWORK: "0" },
				encoding: "utf8",
			},
		);
		assert.equal(result.status, 1);
		assert.match(result.stdout + result.stderr, /ERR_PNPM_OUTDATED_LOCKFILE/);
	} finally {
		rmSync(cwd, { force: true, recursive: true });
	}
});

test("CI checks registry signatures and the approved native package before rebuilding", () => {
	const steps: { run?: string }[] = parse(read(workflow)).jobs.linux.steps;
	const commands = steps.flatMap((step) => step.run?.split("\n") ?? []);
	let previous = -1;
	for (const command of [
		"node scripts/supply-chain.ts",
		"corepack install",
		"pnpm install --frozen-lockfile --ignore-scripts",
		"pnpm audit signatures",
		"pnpm audit --audit-level high",
		"pnpm run check:deps",
		"pnpm rebuild node-pty@1.1.0",
	]) {
		const index = commands.indexOf(command);
		assert.ok(index > previous, command);
		previous = index;
	}
});

test("Monaco and the preview share the approved HTML sanitizer", () => {
	const sanitizer = JSON.parse(read("package.json")).dependencies.dompurify;
	assert.equal(settings.overrides["monaco-editor>dompurify"], sanitizer);
	assert.deepEqual(
		Object.keys(lock.packages).filter((name) => name.startsWith("dompurify@")),
		["dompurify@" + sanitizer],
	);
});
