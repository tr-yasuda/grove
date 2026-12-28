import {
  mkdtemp,
  rm,
  truncate,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import * as worktreeFiles from "../git/files.ts";
import { verifiedVineflower } from "./vineflowerTool.ts";

test("起動環境の相対パスを実行ファイルとして扱わない", async () => {
  vi.stubEnv("GROVE_VINEFLOWER_JAR", "downloads/vineflower-1.12.0.jar");
  try {
    await expect(verifiedVineflower()).rejects.toThrow(/absolute path/u);
  } finally {
    vi.unstubAllEnvs();
  }
});

test("公開版と違う容量を拒否し、同じ容量から読込中に切り詰められた場合もファイルを閉じる", async () => {
  const directory = await mkdtemp(join(tmpdir(), "grove-vineflower-tool-"));
  const path = join(directory, "vineflower-1.12.0.jar");
  vi.stubEnv("GROVE_VINEFLOWER_JAR", path);
  try {
    await writeFile(path, "");
    await expect(verifiedVineflower()).rejects.toThrow(/does not match/u);

    await truncate(path, 1_633_863);
    const readExactBytes = worktreeFiles.readExactBytes;
    const opened: FileHandle[] = [];
    vi.spyOn(worktreeFiles, "readExactBytes").mockImplementationOnce(
      async (file, size, onEarlyEnd) => {
        opened.push(file);
        await truncate(path, 0);
        return readExactBytes(file, size, onEarlyEnd);
      },
    );
    await expect(verifiedVineflower()).rejects.toThrow(/does not match/u);
    expect(opened).toHaveLength(1);
    await expect(opened[0]?.stat()).rejects.toMatchObject({ code: "EBADF" });
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
});
