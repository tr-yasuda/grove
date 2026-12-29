import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  symlink,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Service } from "../src/service.ts";
import {
  installStylelintFixture,
  stylelintConfig,
  stylelintDraft,
  stylelintPath,
  stylelintSaved,
} from "./fixtures/editorStylelint.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const configName = ".stylelintrc.json";
const draft = stylelintSaved + stylelintDraft;
const packages = ["packages/site", "packages/docs"] as const;

describe("エディターからの Stylelint 実行", () => {
  let scratch: string;
  let repository: string;
  let service: Service;

  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(), "grove-stylelint-editor-"));
    vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
    repository = join(scratch, "repo");
    for (const directory of packages) {
      await mkdir(join(repository, directory, "src"), { recursive: true });
      await writeFile(
        join(repository, directory, stylelintPath),
        stylelintSaved,
      );
      await writeFile(join(repository, directory, configName), stylelintConfig);
    }
    await writeFile(join(repository, ".gitignore"), "node_modules/\n");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    service = new Service(join(scratch, "sessions.sqlite"), () => {});
  });

  afterEach(async () => {
    await service?.shutdown();
    service?.store.db.close();
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  });

  it("pnpm の共有ストアにリンクしたパッケージから manifest の CLI を起動する", async () => {
    const session = await service.api.create(repository, "pnpm ワークスペース");
    const directory = join(session.cwd, packages[0]);
    await installStylelintFixture(directory);
    const linked = join(directory, "node_modules", "stylelint");
    const sharedStore = join(
      session.cwd,
      "node_modules/.pnpm/stylelint@18.1.0/node_modules",
    );
    await mkdir(sharedStore, { recursive: true });
    const installed = join(sharedStore, "stylelint");
    await rename(linked, installed);
    await symlink(installed, linked);
    const otherBin = join(directory, "node_modules/.bin");
    await mkdir(otherBin);
    await writeFile(
      join(otherBin, "stylelint"),
      `#!${process.execPath}\nprocess.exitCode = 1;\n`,
      { mode: 0o700 },
    );
    const filename = `${packages[0]}/${stylelintPath}`;
    const approval = await service.api.prepareStylelint(session.id, filename);
    expect(approval).toMatchObject({
      executable: join(installed, "bin", "stylelint.mjs"),
    });
    if (!("token" in approval))
      throw new Error("Stylelint の承認を作成できません。");
    await expect(
      service.api.runStylelint(session.id, filename, approval.token, draft),
    ).resolves.toMatchObject({ kind: "checked", total: 1 });
  });

  it("モジュールの package.json に記載された設定を使う", async () => {
    const session = await service.api.create(repository, "CSS 設定");
    const module = join(session.cwd, packages[0]);
    const filename = `${packages[0]}/${stylelintPath}`;
    await installStylelintFixture(module);
    const manifest = join(module, "package.json");
    await writeFile(manifest, `{"stylelint":${stylelintConfig}}\n`);
    const approval = await service.api.prepareStylelint(session.id, filename);
    expect(approval).toMatchObject({ config: manifest });
    if (!("token" in approval))
      throw new Error("Stylelint の承認を作成できません。");
    const checked = await service.api.runStylelint(
      session.id,
      filename,
      approval.token,
      draft,
    );
    expect(checked).toMatchObject({
      kind: "checked",
      total: 1,
      issues: [{ ruleId: "color-no-invalid-hex", line: 2, column: 17 }],
    });
  });

  it("別モジュールや別セッションの同名ファイルには承認を使い回せない", async () => {
    const first = await service.api.create(repository, "CSS 編集");
    const second = await service.api.create(repository, "別の CSS 編集");
    await installStylelintFixture(join(first.cwd, packages[0]));
    await installStylelintFixture(join(first.cwd, packages[1]));
    await installStylelintFixture(join(second.cwd, packages[0]));
    const [firstPath, secondPath] = packages.map(
      (directory) => `${directory}/${stylelintPath}`,
    );
    await writeFile(
      join(first.cwd, packages[1], configName),
      '{"rules":{"block-no-empty":[true,{"severity":"warning"}]}}\n',
    );
    const approval = await service.api.prepareStylelint(first.id, firstPath);
    if (!("token" in approval))
      throw new Error("Stylelint の承認を作成できません。");
    expect(approval.config).toBe(join(first.cwd, packages[0], configName));
    await expect(
      service.api.runStylelint(first.id, secondPath, approval.token, draft),
    ).resolves.toEqual({ kind: "changed" });
    await expect(
      service.api.runStylelint(second.id, firstPath, approval.token, draft),
    ).resolves.toEqual({ kind: "changed" });
    await expect(
      service.api.runStylelint(first.id, firstPath, approval.token, draft),
    ).resolves.toMatchObject({ kind: "checked", total: 1 });
    await expect(
      service.api.runStylelint(first.id, firstPath, approval.token, draft),
    ).resolves.toEqual({ kind: "changed" });

    const docs = await service.api.prepareStylelint(first.id, secondPath);
    if (!("token" in docs))
      throw new Error("Stylelint の承認を作成できません。");
    expect(docs.config).toBe(join(first.cwd, packages[1], configName));
    await expect(
      service.api.runStylelint(
        first.id,
        secondPath,
        docs.token,
        stylelintSaved + ".draft {}\n",
      ),
    ).resolves.toMatchObject({
      kind: "checked",
      total: 1,
      issues: [{ severity: 1, ruleId: "block-no-empty" }],
    });
  });

  it("PostCSS の検査は設定のリンクや構文エラーで親の設定に切り替えない", async () => {
    const { id, cwd } = await service.api.create(repository, "PostCSS の設定");
    const directory = join(cwd, packages[0]);
    const filename = `${packages[0]}/src/app.postcss`;
    await writeFile(join(cwd, filename), stylelintSaved);
    await installStylelintFixture(directory);
    await rm(join(directory, configName));
    await writeFile(join(directory, ".config"), "project settings\n");

    await expect(service.api.prepareStylelint(id, filename)).resolves.toEqual({
      kind: "noConfig",
    });

    await writeFile(join(cwd, configName), stylelintConfig);
    const untrusted = join(scratch, "external-stylelint.yaml");
    const selected = join(directory, ".stylelintrc.yaml");
    await writeFile(untrusted, "rules: {}\n");
    await symlink(untrusted, selected);
    await expect(service.api.prepareStylelint(id, filename)).resolves.toEqual({
      kind: "noConfig",
    });

    await rm(selected);
    await writeFile(selected, "null\n");
    await expect(service.api.prepareStylelint(id, filename)).resolves.toEqual({
      kind: "noConfig",
    });
    await writeFile(selected, "rules: [\n");
    await expect(
      service.api.prepareStylelint(id, filename),
    ).resolves.toMatchObject({
      config: selected,
      token: expect.any(String),
    });
  });

  it("設定が入れ替わった場合は古い承認でプロセスを開始しない", async () => {
    const session = await service.api.create(repository, "CSS 編集");
    const directory = join(session.cwd, packages[0]);
    await installStylelintFixture(
      directory,
      `#!${process.execPath}\nimport { writeFileSync } from "node:fs"; writeFileSync("executed", "yes");\n`,
    );
    const filename = `${packages[0]}/${stylelintPath}`;
    const approval = await service.api.prepareStylelint(session.id, filename);
    if (!("token" in approval))
      throw new Error("Stylelint の承認を作成できません。");
    const configNext = join(directory, "stylelint-next.json");
    await writeFile(configNext, stylelintConfig);
    await rename(configNext, join(directory, configName));
    await expect(
      service.api.runStylelint(session.id, filename, approval.token, draft),
    ).resolves.toEqual({ kind: "changed" });
    await expect(readFile(join(directory, "executed"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("無視ファイルの追加で承認が失効し、再承認すると無視されたことを返す", async () => {
    const session = await service.api.create(repository, "CSS 編集");
    const directory = join(session.cwd, packages[0]);
    await installStylelintFixture(directory);
    const filename = `${packages[0]}/${stylelintPath}`;
    const approval = await service.api.prepareStylelint(session.id, filename);
    if (!("token" in approval))
      throw new Error("Stylelint の承認を作成できません。");
    const ignore = join(directory, ".stylelintignore");
    await writeFile(ignore, stylelintPath + "\n");
    await expect(
      service.api.runStylelint(session.id, filename, approval.token, draft),
    ).resolves.toEqual({ kind: "changed" });
    const updated = await service.api.prepareStylelint(session.id, filename);
    if (!("token" in updated))
      throw new Error("Stylelint の承認を作成できません。");
    expect(updated.ignore).toBe(ignore);
    await expect(
      service.api.runStylelint(session.id, filename, updated.token, draft),
    ).resolves.toEqual({ kind: "ignored" });
  });

  it.each(["17.1.0", "18.0.0"])(
    "自動修正後の結果を判別できない Stylelint %s の実行を拒否する",
    async (version) => {
      const session = await service.api.create(repository, "旧 Stylelint");
      const directory = join(session.cwd, packages[0]);
      await installStylelintFixture(directory);
      await writeFile(
        join(directory, "node_modules", "stylelint", "package.json"),
        JSON.stringify({ name: "stylelint", version }),
      );
      const filename = `${packages[0]}/${stylelintPath}`;
      await expect(
        service.api.prepareStylelint(session.id, filename),
      ).resolves.toEqual({
        kind: "unsupportedVersion",
      });
    },
  );

  it("TypeScript の設定で検査し、同名の JavaScript 設定を保つ", async () => {
    const session = await service.api.create(repository, "TypeScript 設定");
    const directory = join(session.cwd, packages[0]);
    await installStylelintFixture(directory);
    await rm(join(directory, configName));
    const sibling = join(directory, "stylelint.config.mjs");
    const script = 'export default {"rules":{}};\n';
    const config = join(directory, "stylelint.config.ts");
    await writeFile(join(directory, "package.json"), '{"type":"module"}\n');
    await writeFile(config, `export default ${stylelintConfig.trim()};\n`);
    await writeFile(sibling, script);
    const filename = `${packages[0]}/${stylelintPath}`;
    const approval = await service.api.prepareStylelint(session.id, filename);
    expect(approval).toMatchObject({ config });
    if (!("token" in approval))
      throw new Error("Stylelint の承認を作成できません。");
    await expect(
      service.api.runStylelint(session.id, filename, approval.token, draft),
    ).resolves.toMatchObject({
      kind: "checked",
      total: 1,
      issues: [{ ruleId: "color-no-invalid-hex" }],
    });
    expect(await readFile(sibling, "utf8")).toBe(script);
  });

  it("null の明示設定で未承認の設定へ切り替わる検査を拒否する", async () => {
    const session = await service.api.create(
      repository,
      "CSS 設定の切り替わり",
    );
    const directory = join(session.cwd, packages[0]);
    await installStylelintFixture(directory);
    await writeFile(join(directory, configName), "null\n");
    await writeFile(
      join(directory, "stylelint.config.mjs"),
      "export default { rules: {} };\n",
    );
    const filename = `${packages[0]}/${stylelintPath}`;
    await expect(
      service.api.prepareStylelint(session.id, filename),
    ).resolves.toEqual({
      kind: "noConfig",
    });
  });

  it.each(["リンク", "読込上限を超えた内容"])(
    "Stylelint の設定が %s の場合は修正するまで実行を確認できない",
    async (condition) => {
      const { id, cwd } = await service.api.create(repository, "CSS 設定");
      const directory = join(cwd, packages[0]);
      await installStylelintFixture(directory);
      const filename = `${packages[0]}/${stylelintPath}`;
      const config = join(directory, configName);
      if (condition === "リンク") {
        await rename(config, join(directory, "shared-stylelint.json"));
        await symlink("shared-stylelint.json", config);
      } else {
        await writeFile(config, stylelintConfig.padEnd(1024 * 1024 + 1));
      }

      await expect(service.api.prepareStylelint(id, filename)).resolves.toEqual(
        {
          kind: "noConfig",
        },
      );
      await rm(config);
      await writeFile(config, stylelintConfig);
      await expect(
        service.api.prepareStylelint(id, filename),
      ).resolves.toMatchObject({
        config,
        token: expect.any(String),
      });
    },
  );

  it("作業ツリー外の Stylelint を参照するパッケージでは実行を確認できない", async () => {
    const { id, cwd } = await service.api.create(repository, "CSS 検査");
    const external = join(scratch, "external");
    await installStylelintFixture(external);
    const modules = join(cwd, packages[0], "node_modules");
    await mkdir(modules);
    await symlink(
      join(external, "node_modules", "stylelint"),
      join(modules, "stylelint"),
    );

    await expect(
      service.api.prepareStylelint(id, `${packages[0]}/${stylelintPath}`),
    ).resolves.toEqual({ kind: "unavailable" });
  });

  it.each([
    [
      "パッケージ名が異なる",
      {
        name: "another-package",
        version: "18.1.0",
        bin: { stylelint: "bin/stylelint.mjs" },
      },
    ],
    ["CLI の指定がない", { name: "stylelint", version: "18.1.0" }],
  ])(
    "Stylelint の %s 場合は実行を確認できない",
    async (_condition, metadata) => {
      const { id, cwd } = await service.api.create(repository, "CSS 検査");
      const directory = join(cwd, packages[0]);
      await installStylelintFixture(directory);
      await writeFile(
        join(directory, "node_modules", "stylelint", "package.json"),
        JSON.stringify(metadata),
      );

      await expect(
        service.api.prepareStylelint(id, `${packages[0]}/${stylelintPath}`),
      ).resolves.toEqual({ kind: "unavailable" });
    },
  );

  it("JavaScript 設定が null を返した場合も未承認の設定を実行しない", async () => {
    const session = await service.api.create(
      repository,
      "JavaScript 設定の切り替わり",
    );
    const directory = join(session.cwd, packages[0]);
    await installStylelintFixture(directory);
    await rm(join(directory, configName));
    const selected = join(directory, ".stylelintrc.mjs");
    const replaced = join(directory, "stylelint.config.mjs");
    await writeFile(selected, "export default null;\n");
    await writeFile(
      replaced,
      `import { writeFileSync } from "node:fs"; writeFileSync("executed", "yes"); export default { rules: {} };\n`,
    );
    const filename = `${packages[0]}/${stylelintPath}`;
    const approval = await service.api.prepareStylelint(session.id, filename);
    expect(approval).toMatchObject({ config: selected });
    if (!("token" in approval))
      throw new Error("Stylelint の承認を作成できません。");
    await expect(
      service.api.runStylelint(session.id, filename, approval.token, draft),
    ).resolves.toEqual({ kind: "configuration" });
    await expect(readFile(join(directory, "executed"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("自動修正後の診断を現在の本文の指摘として返さない", async () => {
    const session = await service.api.create(repository, "CSS は検査のみ");
    const directory = join(session.cwd, packages[0]);
    await installStylelintFixture(directory);
    await writeFile(
      join(directory, configName),
      '{"fix":true,"rules":{"color-hex-length":"short"}}\n',
    );
    const filename = `${packages[0]}/${stylelintPath}`;
    const approval = await service.api.prepareStylelint(session.id, filename);
    if (!("token" in approval))
      throw new Error("Stylelint の承認を作成できません。");
    await expect(
      service.api.runStylelint(
        session.id,
        filename,
        approval.token,
        stylelintSaved + ".draft { color: #ffffff; }\n",
      ),
    ).resolves.toEqual({ kind: "autofixed" });
    expect(await readFile(join(session.cwd, filename), "utf8")).toBe(
      stylelintSaved,
    );
  });

  it("設定エラーをファイルの指摘と区別する", async () => {
    const session = await service.api.create(repository, "CSS 不正な設定");
    const directory = join(session.cwd, packages[0]);
    await installStylelintFixture(directory);
    await writeFile(
      join(directory, configName),
      '{"extends":"./missing-stylelint-config.json"}',
    );
    const filename = `${packages[0]}/${stylelintPath}`;
    const approval = await service.api.prepareStylelint(session.id, filename);
    if (!("token" in approval))
      throw new Error("Stylelint の承認を作成できません。");
    await expect(
      service.api.runStylelint(session.id, filename, approval.token, draft),
    ).resolves.toEqual({ kind: "configuration" });
  });

  it("直近の Stylelint 設定に構文エラーがあっても親の設定を確認対象にしない", async () => {
    const { id, cwd } = await service.api.create(repository, "CSS 設定");
    const directory = join(cwd, packages[0]);
    const config = join(directory, configName);
    const filename = `${packages[0]}/${stylelintPath}`;
    await installStylelintFixture(directory);
    await writeFile(join(cwd, configName), '{"rules":{}}');
    await writeFile(config, '{"rules":');

    const before = await service.api.prepareStylelint(id, filename);
    expect(before).toMatchObject({ config, token: expect.any(String) });
    if (!("token" in before))
      throw new Error("Stylelint の承認を作成できません。");
    await writeFile(config, stylelintConfig);
    await expect(
      service.api.runStylelint(id, filename, before.token, draft),
    ).resolves.toEqual({ kind: "changed" });

    const after = await service.api.prepareStylelint(id, filename);
    expect(after).toMatchObject({ config });
    if (!("token" in after))
      throw new Error("Stylelint の承認を作成できません。");
    await expect(
      service.api.runStylelint(id, filename, after.token, draft),
    ).resolves.toMatchObject({
      kind: "checked",
      total: 1,
      issues: [{ ruleId: "color-no-invalid-hex" }],
    });
  });
});
