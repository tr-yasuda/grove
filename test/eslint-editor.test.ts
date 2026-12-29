import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as pause } from "node:timers/promises";
import { join } from "node:path";
import { test, vi, type TestContext } from "vitest";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import {
  installEslintFixture,
  lintConfig,
  lintDraft,
  lintFixConfig,
  lintFixDraft,
  lintFixedDraft,
  lintPath,
  savedLintSource,
} from "./fixtures/editorEslint.ts";
import { waitForTermination } from "./fixtures/waitForTermination.ts";

async function fixture(context: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "grove-eslint-"));
  vi.stubEnv("ADE_WORKTREES", join(root, "worktrees"));
  const service = new Service(join(root, "profile.sqlite"), () => {});
  context.onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });
  const repo = join(root, "repo");
  await mkdir(join(repo, "src"), { recursive: true });
  await writeFile(join(repo, lintPath), savedLintSource);
  await writeFile(join(repo, "eslint.config.mjs"), lintConfig);
  await writeFile(join(repo, ".gitignore"), "/node_modules/\n");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repo, "編集中のファイル");
  const request = (key: string, ...args: unknown[]) =>
    dispatchDesktopRequest(
      {
        ...service.api,
        choose: async () => undefined,
        flushDraftStorage: () => {},
        reloadRenderer: async () => {},
        setDialogLanguage: () => {},
        pluginCatalog: async () => "",
        terminal: async () => {},
        input: () => {},
        terminalDrained: () => {},
      },
      key,
      args,
    );
  return { service, session, request, repo };
}

test.skipIf(process.platform === "win32")(
  "承認した作業ツリーの ESLint が未保存の本文を検査し、終了コード 1 の指摘を返す",
  async (context) => {
    const { session, request, repo } = await fixture(context);
    const executable = await installEslintFixture(session.cwd);
    const target = await request("prepareEslint", session.id, lintPath);
    assert.ok(target && typeof target === "object" && "token" in target);
    assert.deepEqual(target, {
      cwd: session.cwd,
      executable,
      config: join(session.cwd, "eslint.config.mjs"),
      executionDirectory: session.cwd,
      token: target.token,
      inputLimitBytes: 1024 * 1024,
    });
    const result = await request(
      "runEslint",
      session.id,
      lintPath,
      target.token,
      lintDraft,
    );
    assert.deepEqual(result, {
      kind: "checked",
      total: 2,
      issues: [
        {
          severity: 2,
          ruleId: "no-unused-vars",
          message: "'draftOnly' is assigned a value but never used.",
          line: 2,
          column: 7,
        },
        {
          severity: 1,
          ruleId: "no-console",
          message: "Unexpected console statement.",
          line: 2,
          column: 19,
        },
      ],
    });
    assert.equal(
      await readFile(join(session.cwd, lintPath), "utf8"),
      savedLintSource,
    );
    assert.equal(await readFile(join(repo, lintPath), "utf8"), savedLintSource);
  },
);

test.skipIf(process.platform === "win32")(
  "承認した ESLint の自動修正で未保存の本文を直し、修正後の診断を返す",
  async (context) => {
    const { session, request, repo } = await fixture(context);
    await writeFile(join(session.cwd, "eslint.config.mjs"), lintFixConfig);
    await installEslintFixture(session.cwd);
    const target = await request("prepareEslint", session.id, lintPath, "fix");
    assert.ok(target && typeof target === "object" && "token" in target);
    assert.deepEqual(
      await request(
        "runEslint",
        session.id,
        lintPath,
        target.token,
        lintFixDraft,
      ),
      { kind: "changed" },
    );
    const result = await request(
      "runEslint",
      session.id,
      lintPath,
      target.token,
      lintFixDraft,
      "fix",
    );
    assert.deepEqual(result, {
      kind: "fixed",
      text: lintFixedDraft,
      total: 2,
      issues: [
        {
          severity: 2,
          ruleId: "no-unused-vars",
          message: "'draftOnly' is assigned a value but never used.",
          line: 2,
          column: 5,
        },
        {
          severity: 1,
          ruleId: "no-console",
          message: "Unexpected console statement.",
          line: 2,
          column: 17,
        },
      ],
    });
    assert.deepEqual(
      await request(
        "runEslint",
        session.id,
        lintPath,
        target.token,
        lintFixDraft,
        "fix",
      ),
      { kind: "changed" },
    );
    for (const cwd of [repo, session.cwd])
      assert.equal(
        await readFile(join(cwd, lintPath), "utf8"),
        savedLintSource,
      );
  },
);

test.skipIf(process.platform === "win32")(
  "致命的な診断がある場合は修正文を返さず、通常の検査では構文エラーを返す",
  async (context) => {
    const { session, service } = await fixture(context);
    await installEslintFixture(
      session.cwd,
      process.env.GROVE_TEST_ESLINT_CLI
        ? undefined
        : cli(`
import { resolve } from "node:path";
const fix = process.argv.includes("--fix-dry-run");
const parseError = { ruleId: null, fatal: true, severity: 2, message: "Parsing error: Unexpected token =", line: 1, column: 7 };
console.log(JSON.stringify([{
  filePath: resolve("src/app.js"),
  messages: [parseError],
  fatalErrorCount: 1,
  ...(fix ? { output: "let source;" } : {}),
}]));
process.exitCode = 1;
`),
    );
    const source = "const =\n";
    const target = await service.api.prepareEslint(session.id, lintPath, "fix");
    assert.ok("token" in target);
    assert.deepEqual(
      await service.api.runEslint(
        session.id,
        lintPath,
        target.token,
        source,
        "fix",
      ),
      { kind: "fatal" },
    );
    const result = await service.api.runEslint(
      session.id,
      lintPath,
      await tokenFor(service, session.id),
      source,
    );
    assert.equal(result.kind, "checked");
    if (result.kind === "checked")
      assert.match(result.issues[0]?.message ?? "", /Parsing error:/);
  },
);

test.skipIf(process.platform === "win32")(
  "表示上限より後ろに致命的または不正な診断があっても修正文を返さない",
  async (context) => {
    const { session, service } = await fixture(context);
    const run = async (remaining: string) => {
      await installEslintFixture(
        session.cwd,
        cli(`
import { resolve } from "node:path";
const warning = { ruleId: "no-console", severity: 1, message: "Unexpected console statement." };
const messages = Array(100).fill(warning).concat(${remaining});
console.log(JSON.stringify([{
  filePath: resolve("src/app.js"), messages, fatalErrorCount: 0, output: "let draftOnly;",
}]));
process.exitCode = 1;
`),
      );
      const target = await service.api.prepareEslint(
        session.id,
        lintPath,
        "fix",
      );
      assert.ok("token" in target);
      return service.api.runEslint(
        session.id,
        lintPath,
        target.token,
        lintFixDraft,
        "fix",
      );
    };
    assert.deepEqual(await run("{ ...warning, fatal: true }"), {
      kind: "fatal",
    });
    assert.deepEqual(await run("Array(250_000).fill(null)"), {
      kind: "invalidOutput",
    });
  },
);

function cli(body: string) {
  return `#!${process.execPath}\n${body}`;
}

async function tokenFor(service: Service, id: string) {
  const target = await service.api.prepareEslint(id, lintPath);
  assert.ok("token" in target, JSON.stringify(target));
  return target.token;
}

test.skipIf(process.platform === "win32")(
  "作業ツリーの外にある ESLint を選ばず、承認を別のセッションやファイルに転用しない",
  async (context) => {
    const { service, session, repo } = await fixture(context);
    const another = await service.api.create(repo, "別の作業ツリー");
    assert.deepEqual(await service.api.prepareEslint(session.id, lintPath), {
      kind: "unavailable",
    });
    const outside = await installEslintFixture(another.cwd);
    const directory = join(session.cwd, "node_modules", ".bin");
    await mkdir(directory, { recursive: true });
    const link = join(directory, "eslint");
    await symlink(outside, link);
    assert.deepEqual(await service.api.prepareEslint(session.id, lintPath), {
      kind: "unavailable",
    });
    await rm(link);
    await installEslintFixture(session.cwd);
    const token = await tokenFor(service, session.id);
    for (const [id, path] of [
      [another.id, lintPath],
      [session.id, "other.js"],
    ]) {
      assert.deepEqual(
        await service.api.runEslint(id, path, token, lintDraft),
        { kind: "changed" },
      );
    }
    service.api.cancelEslint(session.id, token);
    assert.deepEqual(
      await service.api.runEslint(session.id, lintPath, token, lintDraft),
      { kind: "changed" },
    );
  },
);

test.skipIf(process.platform === "win32")(
  "同じ作業ツリーの待機中に持ち替えた ESLint は、承認済みでも実行しない",
  async (context) => {
    const { service, session } = await fixture(context);
    await installEslintFixture(session.cwd);
    const token = await tokenFor(service, session.id);
    const held = deferred<void>();
    const release = deferred<void>();
    const lock = withWorktreeLock(session.cwd, async () => {
      held.resolve();
      await release.promise;
    });
    await held.promise;
    const result = service.api.runEslint(
      session.id,
      lintPath,
      token,
      lintDraft,
    );
    try {
      await installEslintFixture(session.cwd, cli("process.exitCode = 2;\n"));
    } finally {
      release.resolve();
      await lock;
    }
    assert.deepEqual(await result, { kind: "changed" });
    assert.deepEqual(
      await service.api.runEslint(session.id, lintPath, token, lintDraft),
      { kind: "changed" },
    );
  },
);

test.skipIf(process.platform === "win32")(
  "無視されたファイルと設定エラーを、指摘なしとして扱わない",
  async (context) => {
    const { service, session } = await fixture(context);
    const config = join(session.cwd, "eslint.config.mjs");
    const real = process.env.GROVE_TEST_ESLINT_CLI;
    await writeFile(config, 'export default [{ ignores: ["src/app.js"] }];\n');
    await installEslintFixture(
      session.cwd,
      real
        ? undefined
        : cli(`
import { resolve } from "node:path";
console.log(JSON.stringify([{ filePath: resolve("src/app.js"), messages: [{
  ruleId: null, severity: 1, message: "File ignored because of a matching ignore pattern."
}]}]));
`),
    );
    assert.deepEqual(
      await service.api.runEslint(
        session.id,
        lintPath,
        await tokenFor(service, session.id),
        lintDraft,
      ),
      { kind: "ignored" },
    );
    await writeFile(config, 'throw new Error("fixture config error");\n');
    if (!real)
      await installEslintFixture(session.cwd, cli("process.exitCode = 2;\n"));
    assert.deepEqual(
      await service.api.runEslint(
        session.id,
        lintPath,
        await tokenFor(service, session.id),
        lintDraft,
      ),
      { kind: "configuration" },
    );
  },
);

test.skipIf(process.platform === "win32")(
  "入力と出力を制限し、別ファイルを指す結果は表示しない",
  async (context) => {
    const { service, session } = await fixture(context);
    const run = async (source: string) =>
      service.api.runEslint(
        session.id,
        lintPath,
        await tokenFor(service, session.id),
        source,
      );
    await installEslintFixture(
      session.cwd,
      cli(
        `process.stdout.write("x".repeat(4 * 1024 * 1024 + 1)); ${waitForTermination}`,
      ),
    );
    assert.deepEqual(await run("界".repeat(350_000)), { kind: "inputLimit" });
    assert.deepEqual(await run(lintDraft), { kind: "outputLimit" });
    await installEslintFixture(
      session.cwd,
      cli(`
import { resolve } from "node:path";
console.log(JSON.stringify([{ filePath: resolve("src/not-the-requested-file.js"), messages: [] }]));
`),
    );
    assert.deepEqual(await run(lintDraft), { kind: "invalidOutput" });
  },
);

test.skipIf(process.platform === "win32")(
  "ESLint が報告した対象なしと、不正な文字コード・異常終了を区別する",
  async (context) => {
    const {
      session: { id, cwd },
      service: { api },
    } = await fixture(context);
    for (const [script, kind] of [
      ['process.stdout.write("[]");', "ignored"],
      ["process.stdout.write(Buffer.from([0xff]));", "invalidOutput"],
      ["process.exitCode = 3;", "failed"],
    ]) {
      await installEslintFixture(cwd, `#!${process.execPath}\n${script}\n`);
      const prepared = await api.prepareEslint(id, lintPath);
      assert.ok("token" in prepared);
      assert.deepEqual(
        await api.runEslint(id, lintPath, prepared.token, lintDraft),
        { kind },
      );
      assert.equal(
        await readFile(join(cwd, lintPath), "utf8"),
        savedLintSource,
      );
    }
  },
);

async function waitForFixture(file: string) {
  for (let attempt = 0; attempt < 250; attempt++) {
    try {
      await readFile(file);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await pause(10);
  }
  assert.fail("ESLint の子プロセスが起動しませんでした。");
}

const hangingCheck = cli(`
import { writeFileSync } from "node:fs";
writeFileSync("lint-ready", "");
setInterval(() => {}, 100);
`);

test.skipIf(process.platform === "win32")(
  "実行中の作業ツリーだけ次のタスクを拒否し、別の作業ツリーを検査できる",
  async (context) => {
    const { service, session, repo } = await fixture(context);
    const another = await service.api.create(repo, "並行する作業ツリー");
    await installEslintFixture(session.cwd, hangingCheck);
    await installEslintFixture(another.cwd);
    const token = await tokenFor(service, session.id);
    const result = service.api.runEslint(
      session.id,
      lintPath,
      token,
      lintDraft,
    );
    await waitForFixture(join(session.cwd, "lint-ready"));
    assert.deepEqual(await service.api.prepareEslint(session.id, lintPath), {
      kind: "busy",
    });
    assert.throws(
      () => service.api.run(session.id, "次の依頼"),
      /ESLint を実行中/,
    );
    const otherResult = await service.api.runEslint(
      another.id,
      lintPath,
      await tokenFor(service, another.id),
      savedLintSource,
    );
    assert.deepEqual(otherResult, { kind: "checked", total: 0, issues: [] });
    service.api.cancelEslint(another.id, token);
    assert.equal(await Promise.race([result, pause(40, "running")]), "running");
    service.api.cancelEslint(session.id, token);
    assert.deepEqual(await result, { kind: "cancelled" });
    assert.ok(await tokenFor(service, session.id));
  },
);

test.skipIf(process.platform === "win32")(
  "時間切れで ESLint を止め、次の実行を受け付ける",
  async (context) => {
    const { service, session } = await fixture(context);
    await installEslintFixture(session.cwd, hangingCheck);
    const token = await tokenFor(service, session.id);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const result = service.api.runEslint(
        session.id,
        lintPath,
        token,
        lintDraft,
      );
      await waitForFixture(join(session.cwd, "lint-ready"));
      vi.advanceTimersByTime(15_000);
      assert.deepEqual(await result, { kind: "timeout" });
    } finally {
      vi.useRealTimers();
    }
    assert.ok(await tokenFor(service, session.id));
  },
);

test.skipIf(process.platform === "win32")(
  "終了が ESLint と同じプロセスグループの作業を停止する",
  async (context) => {
    const { service, session } = await fixture(context);
    const worker = `
const { existsSync, writeFileSync } = require("node:fs");
writeFileSync("lint-worker-ready", "");
setInterval(() => {
  if (existsSync("lint-release")) writeFileSync("lint-leftover", "");
}, 5);
`;
    await installEslintFixture(
      session.cwd,
      cli(`
import { spawn } from "node:child_process";
spawn(process.execPath, ["-e", ${JSON.stringify(worker)}], { stdio: "ignore" });
setInterval(() => {}, 100);
`),
    );
    const result = service.api.runEslint(
      session.id,
      lintPath,
      await tokenFor(service, session.id),
      lintDraft,
    );
    await waitForFixture(join(session.cwd, "lint-worker-ready"));
    await service.shutdown();
    assert.deepEqual(await result, { kind: "cancelled" });
    await writeFile(join(session.cwd, "lint-release"), "");
    await pause(75);
    await assert.rejects(readFile(join(session.cwd, "lint-leftover")), {
      code: "ENOENT",
    });
    assert.deepEqual(await service.api.prepareEslint(session.id, lintPath), {
      kind: "changed",
    });
  },
);

test.skipIf(process.platform === "win32")(
  "作業ツリーの外にある設定へ遡らず、確認後に内容が変わった設定で起動しない",
  async (context) => {
    const { service, session } = await fixture(context);
    await installEslintFixture(session.cwd);
    const config = join(session.cwd, "eslint.config.mjs");
    await rm(config);
    await writeFile(
      join(session.cwd, "..", "eslint.config.mjs"),
      'throw new Error("この設定を読み込んではいけません");\n',
    );
    assert.deepEqual(await service.api.prepareEslint(session.id, lintPath), {
      kind: "noConfig",
    });
    await writeFile(config, lintConfig);
    const token = await tokenFor(service, session.id);
    await writeFile(config, "export default [];\n");
    assert.deepEqual(
      await service.api.runEslint(session.id, lintPath, token, lintDraft),
      { kind: "changed" },
    );
  },
);

test.skipIf(process.platform === "win32")(
  "編集中のファイルに最も近い作業ツリー内の flat config を使う",
  async (context) => {
    const { service, session } = await fixture(context);
    const config = join(session.cwd, "src", "eslint.config.mjs");
    const higherPriority = join(session.cwd, "src", "eslint.config.js");
    await mkdir(higherPriority);
    await writeFile(
      config,
      'export default [{ files: ["app.js"], rules: { "no-console": "error" } }];\n',
    );
    const real = process.env.GROVE_TEST_ESLINT_CLI;
    await installEslintFixture(
      session.cwd,
      real
        ? undefined
        : cli(`
import assert from "node:assert/strict";
import { resolve } from "node:path";
assert.deepEqual(process.argv.slice(2), [
  "--stdin", "--stdin-filename", resolve("app.js"), "--format", "json",
  "--no-config-lookup", "--config", resolve("eslint.config.mjs")
]);
console.log(JSON.stringify([{ filePath: resolve("app.js"), messages: [{
  severity: 2, ruleId: "no-console", message: "Unexpected console statement.", line: 2, column: 19
}]}]));
process.exitCode = 1;
`),
    );
    const target = await service.api.prepareEslint(session.id, lintPath);
    assert.ok("token" in target);
    assert.equal(target.config, config);
    assert.equal(target.executionDirectory, join(session.cwd, "src"));
    const result = await service.api.runEslint(
      session.id,
      lintPath,
      target.token,
      lintDraft,
    );
    assert.deepEqual(result, {
      kind: "checked",
      total: 1,
      issues: [
        {
          severity: 2,
          ruleId: "no-console",
          message: "Unexpected console statement.",
          line: 2,
          column: 19,
        },
      ],
    });
    await rm(higherPriority, { recursive: true });
    await symlink(config, higherPriority);
    assert.deepEqual(await service.api.prepareEslint(session.id, lintPath), {
      kind: "noConfig",
    });
  },
);
