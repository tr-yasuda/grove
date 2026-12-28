import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import { Service } from "../src/service.ts";
import {
  htmlClassStart,
  htmlFile,
  htmlSource,
  linkTailwind,
  stylesheet,
  tailwindRepository,
  tailwindServerConfig,
  tailwindStylesheet,
  tsxClassStart,
  tsxFile,
  tsxSource,
} from "./fixtures/tailwindLanguage.ts";

const nodeModules = process.env.GROVE_TAILWIND_NODE_MODULES;

test.skipIf(!nodeModules)(
  "作業ツリーごとに選んだ CSS のテーマを未保存の TSX と HTML に補完する",
  async (context) => {
    assert(nodeModules);
    const root = await mkdtemp(join(tmpdir(), "grove-tailwind-lsp-"));
    vi.stubEnv("ADE_WORKTREES", join(root, "日本語の worktrees"));
    const service = new Service(join(root, "profile.sqlite"), () => {});
    context.onTestFinished(async () => {
      await service.shutdown();
      service.store.db.close();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    });

    const repo = join(root, "repo");
    await tailwindRepository(repo);
    const worktrees = await Promise.all([
      service.api.create(repo, "Mint"),
      service.api.create(repo, "Plum"),
    ]);
    const [mint, plum] = worktrees;
    const importedTheme = join(mint.cwd, "styles", "colors.css");
    await writeFile(importedTheme, "@theme { --color-reload-before: #0bf; }\n");
    await writeFile(
      join(mint.cwd, tailwindStylesheet),
      '@import "./colors.css";\n' + stylesheet("mint"),
    );
    const largeTheme = Array.from({ length: 24 }, (_, family) =>
      Array.from(
        { length: 10 },
        (_, shade) => `--color-fixture-${family}-${shade}00: #0bf;`,
      ).join("\n"),
    ).join("\n");
    await writeFile(
      join(plum.cwd, tailwindStylesheet),
      stylesheet("plum") + `@theme { ${largeTheme} }\n`,
    );
    await Promise.all(
      worktrees.map(({ cwd }) => linkTailwind(cwd, nodeModules)),
    );
    const connections = await Promise.all(
      worktrees.map(async ({ id }) => {
        const approval = await service.api.languageServerPrepare(
          id,
          tailwindServerConfig(nodeModules),
        );
        const connection = await service.api.languageServerStart(
          id,
          approval.token,
        );
        assert.equal(connection.state, "connected", JSON.stringify(connection));
        return connection.id;
      }),
    );

    const prefix = "bg-worktree-";
    const samples = [
      [tsxFile, tsxClassStart, tsxSource],
      [htmlFile, htmlClassStart, htmlSource],
    ] as const;
    for (const [sampleIndex, [path, classStart, source]] of samples.entries()) {
      for (const [index, { id }] of worktrees.entries()) {
        const expected = index === 0 ? "bg-worktree-mint" : "bg-worktree-plum";
        const position = {
          line: 0,
          character: classStart.length + prefix.length,
        };
        const snapshot = {
          path,
          view: sampleIndex + 1,
          version: 1,
          text: classStart + prefix + source.slice(classStart.length),
        };
        const result = await service.api.languageServerQuery(
          id,
          connections[index],
          snapshot,
          "completion",
          position,
        );
        assert.equal(result.kind, "completion", JSON.stringify(result));
        assert.deepEqual(
          result.items.map(({ label }) => label),
          [expected],
        );
        assert.equal(result.items[0].text, expected);
        assert.deepEqual(result.items[0].range, {
          start: { line: 0, character: classStart.length },
          end: position,
        });

        const hoverSnapshot = {
          ...snapshot,
          version: 2,
          text: snapshot.text.replace(prefix, expected),
        };
        const hover = await service.api.languageServerQuery(
          id,
          connections[index],
          hoverSnapshot,
          "hover",
          position,
        );
        assert.equal(hover.kind, "hover", JSON.stringify(hover));
        assert.match(hover.text ?? "", new RegExp(`\\.${expected}\\b`));
      }
    }
    assert.equal(
      (
        await service.api.languageServerQuery(
          mint.id,
          connections[1],
          { path: tsxFile, view: 3, version: 1, text: tsxSource },
          "completion",
          { line: 0, character: tsxClassStart.length },
        )
      ).kind,
      "stale",
    );
    const utilities = [
      {
        typed: "bg-red-500/",
        completed: "bg-red-500/50",
        suggestAgain: undefined,
      },
      {
        typed: "bg-worktree-m!",
        completed: "bg-worktree-mint!",
        suggestAgain: undefined,
      },
      { typed: "hover", completed: "hover:", suggestAgain: true },
    ] as const;
    for (const [
      index,
      { typed, completed, suggestAgain },
    ] of utilities.entries()) {
      const text =
        tsxClassStart + typed + tsxSource.slice(tsxClassStart.length);
      const result = await service.api.languageServerQuery(
        mint.id,
        connections[0],
        { path: tsxFile, view: index + 3, version: 1, text },
        "completion",
        { line: 0, character: tsxClassStart.length + typed.length },
      );
      assert.equal(result.kind, "completion", typed);
      const expected =
        tsxClassStart + completed + tsxSource.slice(tsxClassStart.length);
      const item = result.items.find(
        ({ text: insertion, range }) =>
          range &&
          text.slice(0, range.start.character) +
            insertion +
            text.slice(range.end.character) ===
            expected,
      );
      assert.ok(item, typed);
      assert.equal(item.suggestAgain, suggestAgain, typed);
    }
    const reloadPrefix = "bg-reload-";
    const readReloadedColors = () =>
      service.api.languageServerQuery(
        mint.id,
        connections[0],
        {
          path: tsxFile,
          view: 6,
          version: 1,
          text:
            tsxClassStart +
            reloadPrefix +
            tsxSource.slice(tsxClassStart.length),
        },
        "completion",
        { line: 0, character: tsxClassStart.length + reloadPrefix.length },
      );
    const beforeReload = await readReloadedColors();
    assert.equal(beforeReload.kind, "completion");
    assert.deepEqual(
      beforeReload.items.map(({ label }) => label),
      ["bg-reload-before"],
    );
    await writeFile(importedTheme, "@theme { --color-reload-after: #b0f; }\n");
    await vi.waitFor(
      async () => {
        const afterReload = await readReloadedColors();
        assert.equal(afterReload.kind, "completion");
        assert.deepEqual(
          afterReload.items.map(({ label }) => label),
          ["bg-reload-after"],
        );
      },
      { timeout: 8_000, interval: 150 },
    );
    assert.equal(service.api.languageServerStatus(mint.id)?.state, "connected");

    const scalePrefix = "bg-fixture-23-9";
    const largeThemeResult = await service.api.languageServerQuery(
      plum.id,
      connections[1],
      {
        path: tsxFile,
        view: 3,
        version: 1,
        text:
          tsxClassStart + scalePrefix + tsxSource.slice(tsxClassStart.length),
      },
      "completion",
      { line: 0, character: tsxClassStart.length + scalePrefix.length },
    );
    assert.equal(largeThemeResult.kind, "completion");
    assert.deepEqual(
      largeThemeResult.items.map(({ label }) => label),
      ["bg-fixture-23-900"],
    );

    let stoppedConnection = connections[1];
    for (const invalid of [
      "@theme { color: red; }\n",
      '@import "tailwindcss";\n@theme { --color-incomplete: red;\n',
    ]) {
      await service.api.languageServerStop(plum.id, stoppedConnection);
      await writeFile(join(plum.cwd, tailwindStylesheet), invalid);
      const approval = await service.api.languageServerPrepare(
        plum.id,
        tailwindServerConfig(nodeModules),
      );
      const broken = await service.api.languageServerStart(
        plum.id,
        approval.token,
      );
      stoppedConnection = broken.id;
      assert.equal(broken.state, "connected");
      const result = await service.api.languageServerQuery(
        plum.id,
        broken.id,
        {
          path: tsxFile,
          view: 1,
          version: 1,
          text: tsxSource.replace('""', '"bg-"'),
        },
        "completion",
        { line: 0, character: tsxClassStart.length + 3 },
      );
      assert.equal(result.kind, "failed", invalid);
      const status = service.api.languageServerStatus(plum.id);
      assert.equal(status?.state, "failed");
      assert.equal(status.reason, "tailwindProjectUnavailable");
    }
  },
  45_000,
);
