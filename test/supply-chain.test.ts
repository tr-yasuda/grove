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
import { parse, parseAllDocuments } from "yaml";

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

test("依存関係をインストールする前にリポジトリ内のバージョン固定を検証できる", () => {
	const result = bootstrap();
	assert.equal(result.status, 0, result.stderr);
});
test.each([
	["      - uses: actions/checkout@v6"],
	["      - {uses: actions/checkout@v5}"],
])("参照先が変わり得るGitHub Actionsの指定を拒否する（%s）", (line) => {
	assert.match(
		bootstrap({ [workflow]: read(workflow) + "\n" + line }).stderr,
		/commit SHA/,
	);
});
test("レジストリ設定の上書きを拒否する", () => {
	assert.match(
		bootstrap({
			".npmrc": "@types:registry=https://invalid.example/\n",
		}).stderr,
		/registry configuration/,
	);
});
test("Corepackがパッケージマネージャーを取得する前にダイジェストを確認する", () => {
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
])("バージョンを完全に固定していない依存関係を拒否する（%s）", (version) => {
	const manifest = JSON.parse(read("package.json"));
	manifest.dependencies.react = version;
	assert.match(
		bootstrap({ "package.json": JSON.stringify(manifest) }).stderr,
		/exact version/,
	);
});

test.each(["npm:@types/node@^24", "npm:other@24.19.5", "26.6.12", undefined])(
	"Electron用のNode型定義を未承認の参照に変更できない（%s）",
	(version) => {
		const manifest = JSON.parse(read("package.json"));
		manifest.devDependencies["@electron-types/node"] = version;
		assert.match(
			bootstrap({ "package.json": JSON.stringify(manifest) }).stderr,
			/Review Electron Node types/,
		);
	},
);

const settings = parse(read("pnpm-workspace.yaml"));
const documents = parseAllDocuments(read("pnpm-lock.yaml"));
assert.equal(documents.length, 2);
for (const document of documents) assert.deepEqual(document.errors, []);
const [bootstrapLock, lock] = documents.map((document) => document.toJS());
test("pnpm本体のロックとCorepackが同じ配布物を指定する", () => {
	const manifest = JSON.parse(read("package.json"));
	const version =
		bootstrapLock.importers["."].packageManagerDependencies.pnpm.version;
	const integrity =
		bootstrapLock.packages["pnpm@" + version].resolution.integrity;
	const digest = Buffer.from(
		integrity.slice("sha512-".length),
		"base64",
	).toString("hex");
	assert.equal(manifest.packageManager, `pnpm@${version}+sha512.${digest}`);
});
test("pnpmはスコープ別の転送を使わずHTTPSのレジストリに接続する", () => {
	assert.equal(settings.registry, "https://registry.npmjs.org/");
	assert.equal(settings.strictSsl, true);
	assert.equal(settings.registries, undefined);
});
test("pnpmでは公開後7日間の待機期間に例外を設けない", () => {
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
])("pnpmの保護設定 %s を必須とする", (protection) => {
	assert.equal(settings[protection], true);
});
test("未承認のビルドと暗黙のインストールを禁止する", () => {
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
test("パッケージの出所に関する信頼性の低下を検査し、レビュー済みのQuint依存パッケージだけを例外とする", () => {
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
test("レジストリの全パッケージにSHA-512の整合性情報があり、代替の取得先がない", () => {
	for (const { packages } of [bootstrapLock, lock]) {
		assert.ok(Object.keys(packages).length);
		for (const name of Object.keys(packages)) {
			const resolution = packages[name].resolution;
			assert.deepEqual(Object.keys(resolution), ["integrity"], name);
			assert.match(resolution.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/, name);
		}
	}
});
test("pnpmは固定したロックファイルが古い場合にスクリプトを実行せず処理を拒否する", () => {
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

test("CIは再ビルド前にレジストリの署名と承認済みのネイティブパッケージを確認する", () => {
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
		"pnpm rebuild node-pty",
	]) {
		const index = commands.indexOf(command);
		assert.ok(index > previous, command);
		previous = index;
	}
});

test("Monacoとプレビューは同じ承認済みのHTMLサニタイザーを使う", () => {
	const sanitizer = JSON.parse(read("package.json")).dependencies.dompurify;
	assert.equal(settings.overrides["monaco-editor>dompurify"], sanitizer);
	assert.deepEqual(
		Object.keys(lock.packages).filter((name) => name.startsWith("dompurify@")),
		["dompurify@" + sanitizer],
	);
});
