import { test, vi } from "vitest";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { availableJobs } from "../src/modules/build/jobs.ts";
import { LocalJob } from "../src/modules/build/LocalJob.ts";
import { pinnedPnpm, pnpmManagerLock } from "./fixtures/pnpmProject.ts";
import { indentation } from "../src/modules/editor/indentation.ts";

test("実行時にビルドコマンドを再構成し、任意の引数を受け付けない", async (context) => {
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
  const pending = new LocalJob(dir, job.key, () => {});
  await assert.rejects(
    pending.run(
      async () => {
        project("echo replaced");
      },
      () => undefined,
    ),
    /定義が変更/,
  );
  project("echo changed");
  for (const key of [job.key, "npm run test:unit"])
    await assert.rejects(
      new LocalJob(dir, key, () => assert.fail()).run(
        async () => {},
        () => undefined,
      ),
      /変更/,
    );
  writeFileSync(file, "{");
  assert(!(await availableJobs(dir)).some((j) => j.group === "npm"));
});
test(
  "固定したpnpmでスクリプトをオフライン実行でき、バージョン指定を変更するとジョブが無効になる",
  { skip: process.platform === "win32", timeout: 15000 },
  async (context) => {
    const directory = mkdtempSync(join(tmpdir(), "grove-pnpm-"));
    context.onTestFinished(() =>
      rmSync(directory, { recursive: true, force: true }),
    );
    execFileSync("git", ["init", "-q"], { cwd: directory });
    const check =
      'node -e "process.stdout.write(process.env.COREPACK_ENABLE_NETWORK + process.env.npm_config_user_agent)"';
    const configure = (
      packageManager?: string,
      dependencies?: Record<string, string>,
    ) =>
      writeFileSync(
        join(directory, "package.json"),
        JSON.stringify({ packageManager, dependencies, scripts: { check } }),
      );
    writeFileSync(join(directory, "pnpm-workspace.yaml"), "packages: []");
    configure();
    assert.equal((await availableJobs(directory))[0].command, "pnpm run check");
    rmSync(join(directory, "pnpm-workspace.yaml"));
    configure(pinnedPnpm);
    writeFileSync(join(directory, "yarn.lock"), "");
    const [job] = await availableJobs(directory);
    assert.equal(job.command, "pnpm run check");
    writeFileSync(join(directory, "pnpm-lock.yaml"), pnpmManagerLock);
    // A task approval must not cause pnpm to install dependencies first.
    vi.stubEnv("pnpm_config_offline", "true");
    context.onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    configure(pinnedPnpm, { "grove-not-installed": "1.0.0" });
    let rejectedOutput = "";
    await assert.rejects(
      new LocalJob(directory, job.key, (kind, text) => {
        if (kind === "output") rejectedOutput += text;
      }).run(
        async () => {},
        () => undefined,
      ),
      /タスクが失敗/,
    );
    assert.match(rejectedOutput, /ERR_PNPM_VERIFY_DEPS_BEFORE_RUN/);
    configure(pinnedPnpm);
    let output = "";
    await new LocalJob(directory, job.key, (kind, text) => {
      if (kind === "output") output += text;
    }).run(
      async () => {},
      () => undefined,
    );
    assert.match(output, /0pnpm\//);
    configure("pnpm@9.0.0");
    await assert.rejects(
      new LocalJob(directory, job.key, () => assert.fail()).run(
        async () => {},
        () => undefined,
      ),
      /変更/,
    );
    configure("pnpm@https://example.invalid/untrusted.tgz");
    assert.deepEqual(await availableJobs(directory), []);
  },
);

test("親ディレクトリのEditorConfigを適用し、下位の設定は対象の拡張子だけを上書きする", async (context) => {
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
