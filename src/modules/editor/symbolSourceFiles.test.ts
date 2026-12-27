import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  verifySymbolSourceVersions,
  findNewSymbolSources,
  readSymbolSource,
} from "./symbolSourceFiles.ts";

test("依存ソースの本文が変わると、以前に読み込んだ版を診断に使えない", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "grove-versioned-source-"));
  try {
    const path = "source.ts";
    const source = join(cwd, path);
    await writeFile(source, "export const title: string = 'title';");
    const first = await readSymbolSource(cwd, path);
    expect(first.status).toBe("file");
    if (first.status !== "file") return;
    const versions = [{ path, version: first.version }];
    expect(await verifySymbolSourceVersions(cwd, versions)).toEqual({
      current: true,
      removed: [],
    });
    await writeFile(source, "export const title = 42;");
    expect(await verifySymbolSourceVersions(cwd, versions)).toEqual({
      current: false,
      removed: [],
    });
    await rm(source);
    expect(await verifySymbolSourceVersions(cwd, versions)).toEqual({
      current: false,
      removed: [path],
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("作成された未追跡の候補から Git の無視対象を除く", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "grove-symbol-candidates-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd });
    await writeFile(join(cwd, ".gitignore"), "ignored.ts\n");
    const candidates = ["missing.ts", "added.ts", "ignored.ts"];
    expect(await findNewSymbolSources(cwd, candidates)).toEqual([]);
    await writeFile(join(cwd, "added.ts"), "export {};");
    await writeFile(join(cwd, "ignored.ts"), "export {};");
    expect(await findNewSymbolSources(cwd, candidates)).toEqual(["added.ts"]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
