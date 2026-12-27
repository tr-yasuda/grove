import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { execFileSync } from "node:child_process";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  verifySymbolSourceVersions,
  findNewSymbolSources,
  readSymbolSource,
} from "./symbolSourceFiles.ts";

vi.mock(import("node:fs/promises"), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, open: vi.fn(original.open) };
});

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

test("依存ソースの読み取りが一度失敗しても、同じ版の本文を読み直せる", async ({
  onTestFinished,
}) => {
  const cwd = await mkdtemp(join(tmpdir(), "grove-symbol-source-retry-"));
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  const path = "source.ts";
  const content = "export const title = 'title';";
  await writeFile(join(cwd, path), content);
  const original = await readSymbolSource(cwd, path);
  expect(original).toEqual({
    status: "file",
    content,
    version: expect.any(String),
  });

  vi.mocked(open).mockRejectedValueOnce(
    Object.assign(new Error("I/O error"), { code: "EIO" }),
  );
  onTestFinished(() => {
    vi.mocked(open).mockReset();
  });

  expect(await readSymbolSource(cwd, path)).toEqual({ status: "unreadable" });
  expect(await readSymbolSource(cwd, path)).toEqual(original);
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

test("バイナリのソースは本文を返さず、作業ツリー外の指定を消えた依存ソースとして扱わない", async ({
  onTestFinished,
}) => {
  const cwd = await mkdtemp(join(tmpdir(), "grove-symbol-source-files-"));
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, "asset.ts"), Buffer.from([0, 255]));
  expect(await readSymbolSource(cwd, "asset.ts")).toEqual({
    status: "unreadable",
    version: expect.any(String),
  });
  expect(await readSymbolSource(cwd, "../outside.ts")).toEqual({
    status: "unreadable",
  });
  expect(
    await verifySymbolSourceVersions(cwd, [
      { path: "../outside.ts", version: "old" },
    ]),
  ).toEqual({ current: false, removed: [] });
  const excess = Array.from({ length: 257 }, (_, index) => `file-${index}.ts`);
  await expect(findNewSymbolSources(cwd, excess)).rejects.toThrow(
    errorWithMessage("上限"),
  );
  expect(
    await verifySymbolSourceVersions(
      cwd,
      excess.map((path) => ({ path, version: "old" })),
    ),
  ).toEqual({
    current: false,
    removed: [],
  });
});
