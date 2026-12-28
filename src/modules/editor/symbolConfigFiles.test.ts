import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  matchSymbolConfigVersions,
  readSymbolConfigFile,
} from "./symbolConfigFiles.ts";

test("設定への経路にリンクがある場合はリンク先の設定の有無にかかわらず拒否する", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-symbol-config-"));
  try {
    const worktree = join(scratch, "worktree");
    const sibling = join(scratch, "sibling");
    await mkdir(worktree);
    await mkdir(sibling);
    await symlink(sibling, join(worktree, "link"), "dir");
    await writeFile(join(sibling, "tsconfig.json"), "{}");
    await writeFile(join(worktree, "plain-file"), "ordinary");
    expect(await readSymbolConfigFile(worktree, "link/tsconfig.json")).toEqual({
      status: "unreadable",
    });
    expect(
      await readSymbolConfigFile(worktree, "link/nested/tsconfig.json"),
    ).toEqual({
      status: "unreadable",
    });
    expect(
      await readSymbolConfigFile(worktree, "nested/tsconfig.json"),
    ).toEqual({
      status: "missing",
    });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("依存範囲の照合では、設定の内容の更新と以前なかった設定の追加を検出する", async ({
  onTestFinished,
}) => {
  const worktree = await mkdtemp(
    join(tmpdir(), "grove-symbol-config-versions-"),
  );
  onTestFinished(() => rm(worktree, { recursive: true, force: true }));
  const path = "tsconfig.json";
  const missing = "jsconfig.json";
  const initial = '{"include":["src"]}';
  await writeFile(join(worktree, path), initial);
  const config = await readSymbolConfigFile(worktree, path);
  expect(config).toMatchObject({ status: "file", content: initial });
  if (config.status !== "file") throw new Error("初期設定を読み込めません。");
  const versions = [
    { path, version: config.version },
    { path: missing, version: null },
  ];
  expect(await matchSymbolConfigVersions(worktree, versions)).toBe(true);
  await writeFile(join(worktree, path), '{"include":["test"]}');
  expect(await matchSymbolConfigVersions(worktree, versions)).toBe(false);
  await writeFile(join(worktree, path), initial);
  expect(await matchSymbolConfigVersions(worktree, versions)).toBe(true);
  await writeFile(join(worktree, missing), "{}");
  expect(await matchSymbolConfigVersions(worktree, versions)).toBe(false);
  await rm(join(worktree, path));
  expect(await matchSymbolConfigVersions(worktree, [versions[0]])).toBe(false);
});

test("設定の読込量と照合件数の上限を守り、読めない設定を存在しない設定と扱わない", async ({
  onTestFinished,
}) => {
  const worktree = await mkdtemp(join(tmpdir(), "grove-symbol-config-limit-"));
  onTestFinished(() => rm(worktree, { recursive: true, force: true }));
  const path = "tsconfig.json";
  const limit = 64 * 1024;
  await writeFile(join(worktree, path), "{}".padEnd(limit));
  expect(await readSymbolConfigFile(worktree, path)).toMatchObject({
    status: "file",
  });
  await writeFile(join(worktree, path), "{}".padEnd(limit + 1));
  expect(await readSymbolConfigFile(worktree, path)).toEqual({
    status: "unreadable",
  });
  expect(
    await matchSymbolConfigVersions(worktree, [{ path, version: null }]),
  ).toBe(false);
  const candidates = Array.from({ length: 64 }, (_, index) => ({
    path: `config-${index}.json`,
    version: null,
  }));
  expect(await matchSymbolConfigVersions(worktree, candidates)).toBe(true);
  expect(
    await matchSymbolConfigVersions(worktree, [
      ...candidates,
      { path: "extra.json", version: null },
    ]),
  ).toBe(false);
});
