import { errorWithMessage } from "../../test/errorWithMessage.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { diskUsageKiB } from "./diskUsage.ts";

test("du が容量を報告できないときはエラーを返し、容量0と取り違えない", async ({
  onTestFinished,
}) => {
  const directory = mkdtempSync(join(tmpdir(), "grove-du-invalid-"));
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  });
  vi.stubEnv("PATH", directory);
  const command = join(directory, "du");
  writeFileSync(command, `#!${process.execPath}\nconsole.log("unknown .");\n`, {
    mode: 0o700,
  });
  await expect(diskUsageKiB(directory)).rejects.toThrow(
    errorWithMessage("容量を確認できません。"),
  );
  writeFileSync(command, `#!${process.execPath}\nconsole.log("0\\t.");\n`);
  await expect(diskUsageKiB(directory)).resolves.toBe(0);
});
