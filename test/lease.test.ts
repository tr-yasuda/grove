import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { acquireProfile } from "../src/persistence/lease.ts";
test(
  "プロファイルの所有プロセスが終了するまで別プロセスは復旧処理を実行できない",
  {
    timeout: 10000,
  },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "grove-lock-"));
    const path = join(dir, "lock");
    const child = spawn(process.execPath, [
      "--input-type=module",
      "-e",
      `import {acquireProfile} from './src/persistence/lease.ts';const release=acquireProfile(process.argv[1]);process.stdout.write(String(!!release)+"\\n");setInterval(()=>{},10000)`,
      path,
    ]);
    try {
      const [line] = await once(child.stdout, "data");
      assert.equal(String(line).trim(), "true");
      assert.equal(acquireProfile(path), undefined);
      const closed = once(child, "close");
      child.kill("SIGKILL");
      await closed;
      const release = acquireProfile(path);
      assert(release);
      release();
    } finally {
      child.kill();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("ロックファイルが破損している場合は二重起動と区別して失敗を返し、元のファイルを保持する", ({
  onTestFinished,
}) => {
  const directory = mkdtempSync(join(tmpdir(), "grove-invalid-lock-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "grove.lock.sqlite");
  const existing = "invalid SQLite lock file";
  writeFileSync(path, existing);

  assert.throws(() => acquireProfile(path), /not a database/i);
  assert.equal(readFileSync(path, "utf8"), existing);
});
