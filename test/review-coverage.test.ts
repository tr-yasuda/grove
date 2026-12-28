import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  access,
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, vi, type TestContext } from "vitest";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import { Service } from "../src/service.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const sourcePath = "totals.mjs";
const originalSource = "export const total = (amount) => amount + 1;\n";
const source = [
  "export function total(amount) {",
  "  if (amount < 0) {",
  "    return 0;",
  "  }",
  "  return amount + 1;",
  "}",
  "",
].join("\n");

async function setup({ onTestFinished }: TestContext) {
  const scratch = await realpath(
    await mkdtemp(join(tmpdir(), "grove-review-coverage-")),
  );
  const repository = join(scratch, "repository");
  const temporary = join(scratch, "temporary");
  const service = new Service(join(scratch, "grove.sqlite"), () => {});
  onTestFinished(async () => {
    try {
      await service.shutdown();
    } finally {
      service.store.db.close();
      vi.unstubAllEnvs();
      await rm(scratch, { force: true, recursive: true });
    }
  });
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  await mkdir(temporary);
  vi.stubEnv("TMPDIR", temporary);
  await mkdir(repository);
  await writeFile(join(repository, ".gitignore"), "node_modules/\ncoverage/\n");
  await writeFile(join(repository, sourcePath), originalSource);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository, encoding: "utf8" });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial totals");
  const { id, cwd } = await service.api.create(repository, "Coverage");
  await writeFile(join(cwd, sourcePath), source);
  const observe = () => service.api.inspect(id);
  const measure = (
    target: string,
    nonce = randomUUID(),
    path = sourcePath,
    version = fileTextVersion(source),
  ) => service.api.measureReviewCoverage(id, path, target, version, nonce);
  return { cwd, id, service, scratch, temporary, observe, measure, git };
}

const coveragePackages = ["vitest", "@vitest/coverage-v8"] as const;

async function installRealCoverage(cwd: string) {
  const dependencies = join(cwd, "node_modules");
  for (const name of coveragePackages) {
    const packageManifest = fileURLToPath(
      import.meta.resolve(`${name}/package.json`),
    );
    const original = dirname(await realpath(packageManifest));
    const packageDirectory = join(dependencies, name);
    await cp(original, packageDirectory, { recursive: true });
    const { dependencies: declared, peerDependencies: peers } = JSON.parse(
      await readFile(packageManifest, "utf8"),
    ) as {
      dependencies: Record<string, string>;
      peerDependencies: Record<string, string>;
    };
    const installed = name.startsWith("@")
      ? dirname(dirname(original))
      : dirname(original);
    for (const dependency of Object.keys({ ...declared, ...peers })) {
      if (coveragePackages.some((name) => name === dependency)) continue;
      const origin = await realpath(join(installed, dependency)).catch(
        () => undefined,
      );
      if (!origin) continue;
      const link = join(packageDirectory, "node_modules", dependency);
      await mkdir(dirname(link), { recursive: true });
      await symlink(origin, link, "dir");
    }
  }
}

test(
  "レビューの対象ツリーから実 Vitest を起動し、追加分岐の計測結果を返す",
  { timeout: 15_000 },
  async (context) => {
    const { cwd, observe, measure, git, temporary } = await setup(context);
    await installRealCoverage(cwd);
    const configuration = `export default {
  test: {
    maxWorkers: 1,
    coverage: { include: ["${sourcePath}"], thresholds: { lines: 1, autoUpdate: true } },
  },
};\n`;
    await writeFile(join(cwd, "vitest.config.mjs"), configuration);
    await writeFile(
      join(cwd, "totals.test.mjs"),
      [
        'import { expect, test } from "vitest";',
        'import { total } from "./totals.mjs";',
        'test("adds the fee", () => expect(total(5)).toBe(6));',
      ].join("\n"),
    );
    await writeFile(join(cwd, sourcePath), source.replaceAll("\n", "\r\n"));
    await mkdir(join(cwd, "coverage"));
    const existingReport = join(cwd, "coverage", "lcov.info");
    await writeFile(existingReport, "pre-existing report\n");
    const { rev: target } = await observe();
    const result = await measure(target);
    expect(result).toMatchObject({
      kind: "measured",
      path: sourcePath,
      absolutePath: join(cwd, sourcePath),
    });
    if (result.kind !== "measured")
      throw new Error(`計測に失敗しました (${result.kind})`);
    const record = result.report
      .split("end_of_record")
      .find((text) => text.includes(`SF:${sourcePath}\n`));
    expect(record?.split("\n")).toEqual(
      expect.arrayContaining(["DA:3,0", "DA:5,1"]),
    );
    expect(await readFile(existingReport, "utf8")).toBe(
      "pre-existing report\n",
    );
    expect(await readFile(join(cwd, "vitest.config.mjs"), "utf8")).toBe(
      configuration,
    );
    expect((await observe()).rev).toBe(target);
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(await readdir(temporary)).toEqual([]);

    await writeFile(
      join(cwd, "totals.test.mjs"),
      [
        'import { expect, test } from "vitest";',
        'import { total } from "./totals.mjs";',
        'test("has an unrecorded snapshot", () => expect(total(5)).toMatchSnapshot());',
      ].join("\n"),
    );
    const withMissingSnapshot = (await observe()).rev;
    expect(await measure(withMissingSnapshot)).toEqual({ kind: "testFailed" });
    await expect(access(join(cwd, "__snapshots__"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect((await observe()).rev).toBe(withMissingSnapshot);
    expect(await readdir(temporary)).toEqual([]);
  },
);

async function installLauncher(
  cwd: string,
  program: string,
  version = "5.1.2",
  providerVersion = version,
) {
  const vitest = join(cwd, "node_modules", "vitest");
  const provider = join(cwd, "node_modules", "@vitest", "coverage-v8");
  await mkdir(vitest, { recursive: true });
  await mkdir(provider, { recursive: true });
  await writeFile(
    join(vitest, "package.json"),
    JSON.stringify({ name: "vitest", version }),
  );
  await writeFile(
    join(provider, "package.json"),
    JSON.stringify({ name: "@vitest/coverage-v8", version: providerVersion }),
  );
  await writeFile(join(vitest, "vitest.mjs"), program);
  return { vitest, provider };
}

const reportLauncher = `
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
await writeFile("node_modules/coverage.started", "");
const output = process.argv[process.argv.indexOf("--coverage.reportsDirectory") + 1];
await mkdir(output, { recursive: true });
await writeFile(join(output, "lcov.info"), "SF:totals.mjs\\nDA:5,1\\nend_of_record\\n");
`;

test("レビューの版・本文を再確認し、確認が一致しないと Vitest を起動しない", async (context) => {
  const { cwd, observe, measure, temporary } = await setup(context);
  await installLauncher(cwd, reportLauncher);
  const { rev: selected } = await observe();
  const wrongVersion = fileTextVersion(originalSource);
  expect(
    await measure(selected, randomUUID(), sourcePath, wrongVersion),
  ).toEqual({ kind: "stale" });
  await writeFile(join(cwd, "other.mjs"), "export const fee = 2;\n");
  expect(await measure(selected)).toEqual({ kind: "stale" });
  const { rev: current } = await observe();
  expect(await measure(current, randomUUID(), "missing.mjs")).toEqual({
    kind: "worktreeUnreadable",
  });
  await expect(
    access(join(cwd, "node_modules/coverage.started")),
  ).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readdir(temporary)).toEqual([]);
});

test("ローカルの Vitest または同じ版の V8 プロバイダーを使えない場合は起動しない", async (context) => {
  const { cwd, scratch, observe, measure } = await setup(context);
  const { rev: target } = await observe();
  expect(await measure(target)).toEqual({ kind: "unavailable" });
  const { vitest, provider } = await installLauncher(cwd, reportLauncher);
  const outOfTree = join(scratch, "external-vitest");
  await rename(vitest, outOfTree);
  await symlink(outOfTree, vitest, "dir");
  expect(await measure(target)).toEqual({ kind: "unavailable" });
  await rm(vitest);
  await rename(outOfTree, vitest);

  const launcher = join(vitest, "vitest.mjs");
  await rm(launcher);
  await mkdir(launcher);
  expect(await measure(target)).toEqual({ kind: "unavailable" });
  await rm(launcher, { recursive: true });
  await writeFile(launcher, reportLauncher);

  const manifest = join(provider, "package.json");
  await writeFile(manifest, "{ truncated manifest");
  expect(await measure(target)).toEqual({ kind: "unavailable" });
  const rejected = [
    ["vitest", "@vitest/coverage-v8", "5.1.2", "5.1.1"],
    ["vitest", "@vitest/coverage-v8", "4.0.18", "4.0.18"],
    ["vitest", "@vitest/coverage-v8", "6.0.0", "6.0.0"],
    ["not-vitest", "@vitest/coverage-v8", "5.1.2", "5.1.2"],
    ["vitest", "not-coverage-v8", "5.1.2", "5.1.2"],
  ];
  for (const [name, providerName, version, providerVersion] of rejected) {
    await writeFile(
      join(vitest, "package.json"),
      JSON.stringify({ name, version }),
    );
    await writeFile(
      manifest,
      JSON.stringify({ name: providerName, version: providerVersion }),
    );
    expect(await measure(target)).toEqual({ kind: "unsupportedVersion" });
  }
  await expect(
    access(join(cwd, "node_modules/coverage.started")),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

test.for([
  ["テスト失敗", reportLauncher + "process.exitCode = 1;", "testFailed"],
  ["出力なし", "export {};", "reportMissing"],
  [
    "容量超過",
    reportLauncher +
      'await (await import("node:fs/promises")).truncate(join(output, "lcov.info"), 8 * 1024 * 1024 + 1);',
    "reportTooLarge",
  ],
] as const)(
  "%sのときは作業ツリーに残った古いレポートを返さない",
  async ([_condition, program, kind], context) => {
    const { cwd, temporary, observe, measure } = await setup(context);
    await installLauncher(cwd, program);
    await mkdir(join(cwd, "coverage"));
    const old = join(cwd, "coverage/lcov.info");
    await writeFile(old, "old coverage report");
    expect(await measure((await observe()).rev)).toEqual({ kind });
    expect(await readFile(old, "utf8")).toBe("old coverage report");
    expect(await readdir(temporary)).toEqual([]);
  },
);

const gatedReportLauncher =
  `
import { existsSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
const { writeFile: mark } = await import("node:fs/promises");
await mark("node_modules/started", "");
while (!existsSync("node_modules/proceed")) await wait(20);
` + reportLauncher;

function waitForLauncher(cwd: string) {
  return vi.waitFor(() => access(join(cwd, "node_modules/started")), {
    timeout: 5000,
  });
}

test("計測中に対象ファイルを同じ本文で置き換えたときも結果を破棄する", async (context) => {
  const { cwd, temporary, observe, measure } = await setup(context);
  await installLauncher(cwd, gatedReportLauncher);
  const { rev: target } = await observe();
  const measured = measure(target);
  await waitForLauncher(cwd);
  const replacement = join(cwd, "node_modules", "replacement.mjs");
  await writeFile(replacement, source);
  await rename(replacement, join(cwd, sourcePath));
  expect((await observe()).rev).toBe(target);
  await writeFile(join(cwd, "node_modules/proceed"), "");
  expect(await measured).toEqual({ kind: "stale" });
  expect(await readdir(temporary)).toEqual([]);
});

test("別の計測の取り消しを無視し、指定された計測だけを結果を返さず停止する", async (context) => {
  const { cwd, id, service, temporary, observe, measure } =
    await setup(context);
  await installLauncher(cwd, gatedReportLauncher, "4.1.0");
  const { rev: target } = await observe();
  const first = measure(target);
  await waitForLauncher(cwd);
  expect(service.hasActiveReviewCoverage).toBe(true);
  expect(await measure(target)).toEqual({ kind: "busy" });
  service.api.cancelReviewCoverage(id, randomUUID());
  await writeFile(join(cwd, "node_modules/proceed"), "");
  expect(await first).toMatchObject({ kind: "measured", path: sourcePath });
  expect(service.hasActiveReviewCoverage).toBe(false);

  await rm(join(cwd, "node_modules/started"));
  await rm(join(cwd, "node_modules/proceed"));
  const nonce = randomUUID();
  const second = measure(target, nonce);
  await waitForLauncher(cwd);
  service.api.cancelReviewCoverage(id, nonce);
  expect(await second).toEqual({ kind: "cancelled" });
  expect(service.hasActiveReviewCoverage).toBe(false);
  expect(await readdir(temporary)).toEqual([]);
});

test("アーカイブ済みの計測を受け付けず、サービス終了時には実行中の計測を片付ける", async (context) => {
  const { cwd, id, service, temporary, observe, measure } =
    await setup(context);
  await installLauncher(cwd, gatedReportLauncher);
  const { rev: target } = await observe();
  service.api.archive(id, true);
  expect(await measure(target)).toEqual({ kind: "busy" });
  await expect(access(join(cwd, "node_modules/started"))).rejects.toMatchObject(
    { code: "ENOENT" },
  );
  service.api.archive(id, false);

  const pending = measure(target);
  await waitForLauncher(cwd);
  await service.shutdown();
  expect(await pending).toEqual({ kind: "cancelled" });
  expect(await measure(target)).toEqual({ kind: "busy" });
  expect(service.hasActiveReviewCoverage).toBe(false);
  expect(await readdir(temporary)).toEqual([]);
});

test("一時ディレクトリを作れない場合は計測を開始しない", async (context) => {
  const { cwd, scratch, observe, measure } = await setup(context);
  await installLauncher(cwd, gatedReportLauncher);
  const { rev: target } = await observe();
  vi.stubEnv("TMPDIR", join(scratch, "missing"));
  expect(await measure(target)).toEqual({ kind: "temporary" });
  await expect(access(join(cwd, "node_modules/started"))).rejects.toMatchObject(
    { code: "ENOENT" },
  );
});

test("作業ツリーの保存待ちで計測を取り消した場合は保存後に実行しない", async (context) => {
  const { cwd, id, service, temporary, observe, measure } =
    await setup(context);
  await installLauncher(cwd, reportLauncher);
  const { rev: target } = await observe();
  const saving = deferred<void>();
  const saveCompleted = withWorktreeLock(cwd, () => saving.promise);
  const nonce = randomUUID();
  const pending = measure(target, nonce);
  try {
    await vi.waitFor(async () => {
      expect(await readdir(temporary)).toHaveLength(1);
      expect(service.hasActiveReviewCoverage).toBe(true);
    });
    service.api.cancelReviewCoverage(id, nonce);
  } finally {
    saving.resolve();
    await saveCompleted;
  }
  expect(await pending).toEqual({ kind: "cancelled" });
  await expect(
    access(join(cwd, "node_modules/coverage.started")),
  ).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readdir(temporary)).toEqual([]);
});

test(
  "一時レポートを片付けられない場合は結果を表示せず、権限を戻したら再計測できる",
  { skip: process.platform === "win32" || process.getuid?.() === 0 },
  async (context) => {
    const { cwd, temporary, observe, measure } = await setup(context);
    await installLauncher(
      cwd,
      reportLauncher +
        'await (await import("node:fs/promises")).chmod(output, 0);',
    );
    const { rev: target } = await observe();
    const result = await measure(target);
    const remaining = await readdir(temporary);
    for (const directory of remaining)
      await chmod(join(temporary, directory, "report"), 0o700);
    expect(result).toEqual({ kind: "temporary" });
    expect(remaining).toHaveLength(1);
    await installLauncher(cwd, reportLauncher);
    expect(await measure(target)).toMatchObject({
      kind: "measured",
      path: sourcePath,
    });
    expect(await readdir(temporary)).toEqual(remaining);
  },
);
