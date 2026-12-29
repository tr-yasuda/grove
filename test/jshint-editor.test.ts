import { execFileSync } from "node:child_process";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Service } from "../src/service.ts";
import {
  installJshintFixture,
  jshintConfig,
  jshintDraft,
  jshintPath,
  jshintSaved,
} from "./fixtures/editorJshint.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const packagePath = "packages/site";
const filePath = `${packagePath}/${jshintPath}`;

describe("作業ツリーの JSHint 検査", () => {
  let scratch: string;
  let service: Service;
  let cwd: string;
  let sessionId: string;
  let project: string;
  let executable: string;

  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(), "grove-jshint-editor-"));
    vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
    const repo = join(scratch, "repo");
    await mkdir(join(repo, dirname(filePath)), { recursive: true });
    await writeFile(join(repo, filePath), jshintSaved);
    await writeFile(join(repo, packagePath, ".jshintrc"), jshintConfig);
    await writeFile(join(repo, ".gitignore"), "node_modules/\n");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "JavaScript");
    service = new Service(join(scratch, "sessions.sqlite"), () => {});
    const session = await service.api.create(repo, "JavaScript の検査");
    sessionId = session.id;
    cwd = session.cwd;
    project = join(cwd, packagePath);
    executable = await installJshintFixture(project);
  });

  afterEach(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  });

  async function prepare() {
    const approval = await service.api.prepareJshint(sessionId, filePath);
    if (!("token" in approval))
      throw Error(`JSHint の承認を作成できませんでした（${approval.kind}）。`);
    return approval;
  }

  function check(token: string, text = jshintDraft) {
    return service.api.runJshint(sessionId, filePath, token, text);
  }

  it("最寄りの package.json の jshintConfig を優先し、検査した結果を空の一覧で返す", async () => {
    const manifest = join(project, "package.json");
    await writeFile(manifest, '{"name":"site","jshintConfig":{"undef":false}}');
    const approval = await prepare();
    expect(approval).toMatchObject({
      cwd,
      executable,
      config: manifest,
      executionDirectory: project,
    });
    await expect(check(approval.token)).resolves.toEqual({
      kind: "checked",
      total: 0,
      issues: [],
    });
    await expect(readFile(join(cwd, filePath), "utf8")).resolves.toBe(
      jshintSaved,
    );
  });
  it("実行ディレクトリの親から除外パターンを読み、対象外と指摘なしを区別する", async () => {
    const ignore = join(cwd, ".jshintignore");
    await writeFile(ignore, `${filePath}\n`);
    const approval = await prepare();
    expect(approval.ignore).toBe(ignore);
    await expect(check(approval.token)).resolves.toEqual({ kind: "ignored" });

    await writeFile(join(project, ".jshintignore"), "src/another.js\n");
    const closerIgnore = await prepare();
    expect(closerIgnore.ignore).toBe(join(project, ".jshintignore"));
    await expect(check(closerIgnore.token)).resolves.toMatchObject({
      kind: "checked",
      total: 1,
      issues: [{ ruleId: "W117", line: 1, column: 1 }],
    });
  });
  it("タブのある行に対しては、JSHint の展開済みの列を返さない", async () => {
    const approval = await prepare();
    await expect(check(approval.token, "\tmissing();")).resolves.toEqual({
      kind: "checked",
      total: 1,
      issues: [
        {
          ruleId: "W117",
          message: "'missing' is not defined.",
          severity: 1,
          line: 1,
          column: undefined,
        },
      ],
    });
  });

  it.each(["extends", "prereq"] as const)(
    "設定の %s を読み飛ばさず、検査できない理由を返す",
    async (option) => {
      await writeFile(
        join(project, ".jshintrc"),
        JSON.stringify({
          undef: true,
          [option]:
            option === "extends" ? "../defaults.json" : ["../globals.js"],
        }),
      );
      const approval = await prepare();
      await expect(check(approval.token)).resolves.toEqual({
        kind: "unsupportedConfiguration",
        option,
      });
    },
  );

  it("確認後に設定・除外・CLI・パッケージの版が変わった操作は再承認を求める", async () => {
    const config = join(project, ".jshintrc");
    const ignore = join(project, ".jshintignore");
    await writeFile(ignore, "src/another.js\n");
    for (const file of [
      config,
      ignore,
      executable,
      join(project, "node_modules/jshint/package.json"),
    ]) {
      const approval = await prepare();
      await appendFile(file, "\n");
      await expect(check(approval.token)).resolves.toEqual({ kind: "changed" });
    }
    const refreshed = await prepare();
    await expect(check(refreshed.token)).resolves.toMatchObject({
      kind: "checked",
      total: 1,
    });
    await expect(check(refreshed.token)).resolves.toEqual({ kind: "changed" });
  });

  it("作業ツリーの外で見つかった設定や除外を使わず、外を指す設定リンクも拒否する", async () => {
    const externalConfig = join(dirname(cwd), ".jshintrc");
    const localConfig = join(project, ".jshintrc");
    await writeFile(externalConfig, jshintConfig);
    await writeFile(join(dirname(cwd), ".jshintignore"), "**/demo.js\n");
    const approval = await prepare();
    expect(approval.ignore).toBeUndefined();
    await expect(check(approval.token)).resolves.toMatchObject({
      kind: "checked",
      total: 1,
    });
    await rm(localConfig);
    await expect(
      service.api.prepareJshint(sessionId, filePath),
    ).resolves.toEqual({ kind: "noConfig" });
    await symlink(externalConfig, localConfig);
    await expect(
      service.api.prepareJshint(sessionId, filePath),
    ).resolves.toEqual({ kind: "noConfig" });
  });
  it("最寄りの package.json に設定がなければ、上位の package.json より .jshintrc を選ぶ", async () => {
    await writeFile(
      join(cwd, "package.json"),
      '{"jshintConfig":{"undef":false}}',
    );
    await writeFile(join(project, "package.json"), '{"name":"site"}');
    const approval = await prepare();
    expect(approval.config).toBe(join(project, ".jshintrc"));
    await expect(check(approval.token)).resolves.toMatchObject({
      kind: "checked",
      total: 1,
      issues: [{ ruleId: "W117" }],
    });
  });

  it("JSHint の CLI を起動できない条件と対応外の版を区別する", async () => {
    const manifest = join(project, "node_modules/jshint/package.json");
    await writeFile(
      manifest,
      '{"name":"jshint","version":"2.13.5","bin":{"jshint":"bin/jshint"}}',
    );
    await expect(
      service.api.prepareJshint(sessionId, filePath),
    ).resolves.toEqual({ kind: "unsupportedVersion" });
    await rm(manifest);
    await expect(
      service.api.prepareJshint(sessionId, filePath),
    ).resolves.toEqual({ kind: "unavailable" });
  });

  it("作業ツリーの外にリンクされた JSHint を実行先として提示しない", async () => {
    const installed = join(project, "node_modules", "jshint");
    const external = join(scratch, "external-jshint");
    await rename(installed, external);
    await symlink(external, installed);
    await expect(
      service.api.prepareJshint(sessionId, filePath),
    ).resolves.toEqual({ kind: "unavailable" });
  });

  it("最寄りの package.json が壊れているときは .jshintrc へ切り替えず設定エラーを返す", async () => {
    const manifest = join(project, "package.json");
    await writeFile(manifest, '{"jshintConfig":');
    const approval = await prepare();
    expect(approval.config).toBe(manifest);
    await expect(check(approval.token)).resolves.toEqual({
      kind: "configuration",
    });
    await writeFile(manifest, '{"name":"site"}');
    expect((await prepare()).config).toBe(join(project, ".jshintrc"));
  });

  it("壊れた設定を検査成功にせず、設定を直した後は再承認できる", async () => {
    const config = join(project, ".jshintrc");
    for (const invalid of [
      '{"undef":true',
      "[]",
      '{"overrides":{"*.js":true}}',
    ]) {
      await writeFile(config, invalid);
      await expect(check((await prepare()).token)).resolves.toEqual({
        kind: "configuration",
      });
    }
    await writeFile(config, '/* unused identifiers */\n{"undef":true}\n');
    await expect(check((await prepare()).token)).resolves.toMatchObject({
      kind: "checked",
      total: 1,
    });
  });

  it("上書き設定にある prereq も照合した作業ツリーから外のファイルを読まずに拒否する", async () => {
    await writeFile(
      join(project, ".jshintrc"),
      '{"overrides":{"*.js":{"prereq":["../../globals.js"]}}}',
    );
    await expect(check((await prepare()).token)).resolves.toEqual({
      kind: "unsupportedConfiguration",
      option: "prereq",
    });
  });

  it("負の除外パターンと空行を肯定のファイル除外として扱わない", async () => {
    await writeFile(join(project, ".jshintignore"), "\n!src/demo.js\n");
    await expect(check((await prepare()).token)).resolves.toMatchObject({
      kind: "checked",
      total: 1,
    });
  });

  it("実際に未保存の本文を検査した応答と、別ファイルや不正な出力を区別する", async () => {
    const file = jshintPath;
    const diagnostic = {
      file,
      code: "W117",
      line: 1,
      character: 1,
      reason: "'missing' is not defined.",
    };
    const report = async (value: unknown, exitCode: number) => {
      await writeFile(
        executable,
        `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(JSON.stringify(value))}); process.exitCode=${exitCode};\n`,
      );
      return check((await prepare()).token);
    };
    await expect(
      report({ files: [file + ".different"], issues: [] }, 0),
    ).resolves.toEqual({ kind: "invalidOutput" });
    await expect(
      report(
        {
          files: [file],
          issues: [{ ...diagnostic, file: file + ".different" }],
        },
        2,
      ),
    ).resolves.toEqual({ kind: "invalidOutput" });
    await expect(
      report({ files: [file], issues: [diagnostic] }, 0),
    ).resolves.toEqual({ kind: "invalidOutput" });
    await expect(report({ files: [file], issues: [] }, 2)).resolves.toEqual({
      kind: "invalidOutput",
    });
    await expect(report({ files: [], issues: [] }, 0)).resolves.toEqual({
      kind: "invalidOutput",
    });
    await expect(report("Bad reporter", 0)).resolves.toEqual({
      kind: "invalidOutput",
    });
    await expect(report({ files: [], issues: [] }, 1)).resolves.toEqual({
      kind: "failed",
    });
    await expect(
      report(
        {
          files: [file],
          issues: [
            {
              ...diagnostic,
              code: "E001",
              line: 0,
              character: 0,
              reason: "Bad option: 'bogus'.",
            },
          ],
        },
        2,
      ),
    ).resolves.toEqual({ kind: "configuration" });
    const unpositioned = { ...diagnostic, line: 5, character: 1, code: "E030" };
    await expect(
      report({ files: [file], issues: [unpositioned] }, 2),
    ).resolves.toMatchObject({
      kind: "checked",
      issues: [{ severity: 2, line: undefined, column: undefined }],
    });
  });

  async function prepareStringInspection(fixture: string) {
    await writeFile(
      join(project, ".jshintrc"),
      '{"browser":true,"undef":true}',
    );
    if (!process.env.GROVE_TEST_JSHINT_MODULES)
      await writeFile(
        executable,
        `#!${process.execPath}
const args = process.argv.slice(2);
const file = args[args.indexOf("--filename") + 1];
const { reporter } = require(args[args.indexOf("--reporter") + 1]);
${fixture}
process.exitCode = 2;
`,
      );
    return prepare();
  }

  it("文字列内の循環スコープを持つ指摘と外側の警告を両方表示する", async () => {
    const approval = await prepareStringInspection(`const scope = {};
scope.parent = scope;
reporter([
  { file, error: { code: "W066", reason: "Implied eval. Consider passing a function instead of a string.", line: 2, character: 1, scope: "(main)" } },
  { file, error: { code: "W117", reason: "'missing' is not defined.", line: 2, character: 1, scope } },
], [{ file }]);`);
    await expect(
      check(approval.token, '// outer\nsetTimeout("missing();", 1);'),
    ).resolves.toMatchObject({
      kind: "checked",
      total: 2,
      issues: [
        { ruleId: "W066", line: 2, column: 1 },
        { ruleId: "W117", line: undefined, column: undefined },
      ],
    });
  });

  it("文字列の評価中に本文と同じスコープで返された致命的エラーに移動先を付けない", async () => {
    const approval = await prepareStringInspection(`reporter([
  { file, error: { code: "E041", reason: "Unrecoverable syntax error.", line: 1, character: 1, scope: "(main)" } },
], [{ file, options: { scope: {} } }]);`);
    await expect(
      check(approval.token, '/*jshint -W066 */\nsetTimeout("}", 1);'),
    ).resolves.toMatchObject({
      kind: "checked",
      total: 1,
      issues: [{ ruleId: "E041", line: undefined, column: undefined }],
    });
  });

  it.runIf(Boolean(process.env.GROVE_TEST_JSHINT_MODULES))(
    "実 CLI が文字列内の致命的な指摘を誤った位置に結び付けない",
    async () => {
      const config = join(project, ".jshintrc");
      await writeFile(config, '{"browser":true,"undef":true}');
      await expect(
        check(
          (await prepare()).token,
          'var value;\nsetTimeout("function () {", 1);',
        ),
      ).resolves.toMatchObject({
        kind: "checked",
        total: 4,
        issues: [
          { ruleId: "W066", line: 2, column: 1 },
          { ruleId: "W025", line: undefined, column: undefined },
          { ruleId: "E019", line: undefined, column: undefined },
          { ruleId: "E041", line: undefined, column: undefined },
        ],
      });
      await expect(
        check((await prepare()).token, "var value;\nfunction () {"),
      ).resolves.toMatchObject({
        kind: "checked",
        total: 3,
        issues: [
          { ruleId: "W025", line: 2, column: 10 },
          { ruleId: "E019", line: 2, column: 13 },
          { ruleId: "E041", line: 2, column: 13 },
        ],
      });
      await writeFile(config, '{"browser":true,"undef":true,"maxerr":1}');
      await expect(
        check(
          (await prepare()).token,
          'var value;\nsetTimeout("function () {", 1);',
        ),
      ).resolves.toMatchObject({
        kind: "checked",
        total: 4,
        issues: [
          { ruleId: "W066", line: 2, column: 1 },
          { ruleId: "W025", line: undefined, column: undefined },
          { ruleId: "E019", line: undefined, column: undefined },
          { ruleId: "E043", line: undefined, column: undefined },
        ],
      });
    },
  );

  it.runIf(Boolean(process.env.GROVE_TEST_JSHINT_MODULES))(
    "実 CLI が設定エラーと本文の指示のエラーを区別する",
    async () => {
      const config = join(project, ".jshintrc");
      await writeFile(config, '{"unknownoption":true}');
      await expect(check((await prepare()).token)).resolves.toEqual({
        kind: "configuration",
      });
      await writeFile(config, '{"esversion":6,"esnext":true}');
      await expect(check((await prepare()).token)).resolves.toEqual({
        kind: "configuration",
      });
      await writeFile(
        config,
        '{"undef":true,"overrides":{"*.js":{"undef":false}}}',
      );
      await expect(check((await prepare()).token)).resolves.toEqual({
        kind: "checked",
        total: 0,
        issues: [],
      });
      await expect(
        check((await prepare()).token, "/*jshint unknownoption:true */"),
      ).resolves.toMatchObject({
        kind: "checked",
        total: 1,
        issues: [{ ruleId: "E001", line: 1, column: 1 }],
      });
      await writeFile(join(project, ".jshintignore"), "src/*.js\n");
      await expect(check((await prepare()).token)).resolves.toEqual({
        kind: "ignored",
      });
    },
  );
  it.runIf(Boolean(process.env.GROVE_TEST_JSHINT_MODULES))(
    "実 CLI で作業ディレクトリ相対の overrides を適用し、先頭ハイフンのファイルも検査する",
    async () => {
      await mkdir(join(project, "lib"));
      await writeFile(join(project, "lib/sample-test.js"), jshintSaved);
      await writeFile(join(project, "-config-test.js"), jshintSaved);
      await writeFile(
        join(project, ".jshintrc"),
        '{"undef":true,"overrides":{"lib/*-test.js":{"undef":false},"-*.js":{"undef":false}}}',
      );
      for (const path of ["lib/sample-test.js", "-config-test.js"]) {
        const target = `${packagePath}/${path}`;
        const approval = await service.api.prepareJshint(sessionId, target);
        if (!("token" in approval))
          throw Error("JSHint の承認を作成できませんでした。");
        await expect(
          service.api.runJshint(sessionId, target, approval.token, jshintDraft),
        ).resolves.toEqual({
          kind: "checked",
          total: 0,
          issues: [],
        });
      }
    },
  );
  it.runIf(Boolean(process.env.GROVE_TEST_JSHINT_MODULES))(
    "単一ファイルを検査する CLI では配下のファイルにも一致する除外を使う",
    async () => {
      const ignore = join(project, ".jshintignore");
      await writeFile(ignore, "src/\n");
      await expect(check((await prepare()).token)).resolves.toMatchObject({
        kind: "checked",
        total: 1,
        issues: [{ ruleId: "W117" }],
      });
      await writeFile(ignore, "src/**\n");
      await expect(check((await prepare()).token)).resolves.toEqual({
        kind: "ignored",
      });
    },
  );
});
