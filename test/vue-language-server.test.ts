import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import { Service } from "../src/service.ts";
import {
  componentFile,
  pageVue,
  vueConfiguration,
  vueFile,
  vueProject,
} from "./fixtures/vueLanguage.ts";

const nodeModules = process.env.GROVE_VUE_NODE_MODULES;

test.skipIf(!nodeModules)(
  "Vue テンプレートで別ファイルのコンポーネントの props を補完する",
  async (context) => {
    assert(nodeModules);
    const root = await mkdtemp(join(tmpdir(), "grove-vue-lsp-"));
    vi.stubEnv("ADE_WORKTREES", join(root, "worktrees"));
    const service = new Service(join(root, "profile.sqlite"), () => {});
    context.onTestFinished(async () => {
      await service.shutdown();
      service.store.db.close();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    });
    const repo = join(root, "repo");
    await mkdir(repo);
    await vueProject(repo);
    const session = await service.api.create(repo, "Vue SFC");
    const workspaceModules = join(session.cwd, "node_modules");
    const workspaceTypeScript = join(workspaceModules, "typescript");
    await mkdir(join(workspaceTypeScript, "lib"), { recursive: true });
    await symlink(
      join(nodeModules, "vue"),
      join(workspaceModules, "vue"),
      "dir",
    );
    await writeFile(
      join(workspaceTypeScript, "package.json"),
      '{"name":"typescript","version":"5.9.3"}',
    );
    await writeFile(
      join(workspaceTypeScript, "lib/tsserver.js"),
      "process.exit(19);",
    );

    const approval = await service.api.languageServerPrepare(
      session.id,
      vueConfiguration(nodeModules),
    );
    const connection = await service.api.languageServerStart(
      session.id,
      approval.token,
    );
    assert.equal(connection.state, "connected", JSON.stringify(connection));

    const text = pageVue.replace('display-title="Lunch"', "dis");
    const result = await service.api.languageServerQuery(
      session.id,
      connection.id,
      { path: vueFile, view: 1, version: 1, text },
      "completion",
      { line: 5, character: "  <price-card dis".length },
    );
    assert.equal(result.kind, "completion", JSON.stringify(result));
    const prop = result.items.find(({ label }) => label === "displayTitle");
    assert.equal(prop?.text, 'displayTitle="$1"');
    assert.equal(
      prop?.snippet,
      true,
      "値の入力位置を含む候補としてエディターで展開する",
    );
    const kebab = pageVue.replace('="Lunch">', '="Lunch" it>');
    const kebabCompletion = await service.api.languageServerQuery(
      session.id,
      connection.id,
      { path: vueFile, view: 1, version: 2, text: kebab },
      "completion",
      { line: 5, character: '  <price-card display-title="Lunch" it'.length },
    );
    assert.equal(
      kebabCompletion.kind,
      "completion",
      JSON.stringify(kebabCompletion),
    );
    assert.ok(
      kebabCompletion.items.some(({ label }) => label === "item-count"),
      kebabCompletion.items.map(({ label }) => label).join(", "),
    );

    const slot = pageVue.replace("#actions", "#act");
    const slotCompletion = await service.api.languageServerQuery(
      session.id,
      connection.id,
      { path: vueFile, view: 1, version: 3, text: slot },
      "completion",
      { line: 6, character: "    <template #act".length },
    );
    assert.equal(
      slotCompletion.kind,
      "completion",
      JSON.stringify(slotCompletion),
    );
    assert.ok(
      slotCompletion.items.some(
        ({ label }) => label === "actions" || label === "#actions",
      ),
      slotCompletion.items.map(({ label }) => label).join(", "),
    );

    const definition = await service.api.languageServerQuery(
      session.id,
      connection.id,
      { path: vueFile, view: 1, version: 4, text: pageVue },
      "definition",
      { line: 5, character: "  <price".length },
    );
    assert.equal(definition.kind, "definition", JSON.stringify(definition));
    assert.ok(
      definition.targets.some(({ path }) => path === componentFile),
      JSON.stringify(definition),
    );

    const withoutImport = pageVue
      .replace('import PriceCard from "./PriceCard.vue";', "")
      .replace('<price-card display-title="Lunch">', "<Price>");
    const unimported = await service.api.languageServerQuery(
      session.id,
      connection.id,
      { path: vueFile, view: 1, version: 5, text: withoutImport },
      "completion",
      { line: 5, character: "  <Price".length },
    );
    assert.equal(unimported.kind, "completion", JSON.stringify(unimported));
    assert.ok(
      !unimported.items.some(({ label }) => /price-?card/i.test(label)),
      unimported.items.map(({ label }) => label).join(", "),
    );
  },
  25_000,
);
