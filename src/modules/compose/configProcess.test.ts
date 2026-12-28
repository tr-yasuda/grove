import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { runComposeConfig } from "./configProcess.ts";

test("Compose の起動に失敗した場合は終了として扱い、パイプの障害を外に漏らさない", async () => {
  const directory = await mkdtemp(join(tmpdir(), "grove-config-process-test-"));
  try {
    await expect(
      runComposeConfig(
        join(directory, "missing"),
        [],
        directory,
        " ".repeat(128 * 1024),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("CLI が標準入力を読み終える前に終了しても失敗を呼び出し元に返す", async () => {
  const directory = await mkdtemp(join(tmpdir(), "grove-config-process-test-"));
  try {
    await expect(
      runComposeConfig(
        process.execPath,
        ["-e", "process.exit(2)"],
        directory,
        " ".repeat(1024 * 1024),
        new AbortController().signal,
      ),
    ).rejects.toThrow("Docker Compose configuration failed");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
