import { withTestApp } from "./fixtures/closeTestApp.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron } from "playwright";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const project = resolve(import.meta.dirname, "..");
const executablePath: unknown = createRequire(import.meta.url)("electron");
assert(typeof executablePath === "string");
const root = realpathSync(mkdtempSync(join(tmpdir(), "grove-sqlite-native-")));
const repository = join(root, "repo");
const profile = join(root, "profile");
process.env.ADE_WORKTREES = join(root, "worktrees");

try {
  mkdirSync(repository);
  mkdirSync(profile);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  const path = "snapshot.sqlite";
  const fixture = new DatabaseSync(join(repository, path));
  fixture.exec(
    "CREATE TABLE orders (value); INSERT INTO orders VALUES (9223372036854775807)",
  );
  fixture.close();
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");

  const service = new Service(join(profile, "grove.sqlite"), () => {});
  let session;
  try {
    session = await service.api.create(repository, "SQLite の確認");
  } finally {
    await service.shutdown();
    service.store.db.close();
  }
  const file = join(session.cwd, path);
  const original = readFileSync(file);
  const app = await _electron.launch({
    executablePath,
    args: [project, `--user-data-dir=${profile}`, ...process.argv.slice(2)],
    cwd: project,
    chromiumSandbox: true,
    timeout: 15_000,
  });
  await withTestApp(app, async () => {
    const page = await app.firstWindow();
    page.setDefaultTimeout(8_000);
    await page
      .getByRole("region", { name: "セッション一覧" })
      .getByRole("button", { name: /^SQLite の確認/ })
      .click();
    await page.getByRole("button", { name: "ファイル", exact: true }).click();
    await page.getByTitle(path, { exact: true }).click();
    await page
      .getByRole("region", { name: "SQLite スナップショット" })
      .getByRole("cell", { name: "9223372036854775807", exact: true })
      .waitFor();
    const transferred = await page.evaluate(
      async ({ id, path }) => {
        const result = await window.grove.invoke("sqliteSnapshot", id, path);
        if (
          !result ||
          typeof result !== "object" ||
          !("bytes" in result) ||
          !(result.bytes instanceof ArrayBuffer)
        )
          return null;
        return [...new Uint8Array(result.bytes)];
      },
      { id: session.id, path },
    );
    assert.deepEqual(transferred, [...original]);
    assert.deepEqual(readFileSync(file), original);
  });
} finally {
  rmSync(root, { recursive: true, force: true });
}
