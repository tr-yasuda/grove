import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { content, snapshot } from "../src/git.ts";
import { withIndexLock } from "../src/modules/git/partialIndex.ts";

test("ファイルとGitインデックスが同じ更新日時でも同じ長さの編集を差分から落とさない", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "grove-timestamps-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "core.trustctime", "false");
  git("config", "core.checkStat", "minimal");
  const file = join(cwd, "ledger.txt");
  const index = join(cwd, ".git", "index");
  // Force a timestamp collision in an earlier second without relying on sleep.
  const recorded = new Date("2020-01-01T00:00:00Z");
  writeFileSync(file, "total=007");
  utimesSync(file, recorded, recorded);
  writeFileSync(join(cwd, "other"), "before");
  git("add", "other");
  git("add", "ledger.txt");
  utimesSync(index, recorded, recorded);
  writeFileSync(file, "total=420");
  utimesSync(file, recorded, recorded);
  const originalIndex = readFileSync(index);
  assert.equal(git("diff", "--name-only"), "ledger.txt");
  const revision = await snapshot(cwd);
  assert.equal(await content(cwd, revision, "ledger.txt"), "total=420");
  assert.equal(git("show", ":ledger.txt"), "total=007");
  assert.deepEqual(readFileSync(index), originalIndex);
  assert.equal(statSync(index).mtimeMs, recorded.getTime());
  await withIndexLock(cwd, async ({ stage, writeBlob }) => {
    await stage("100644", await writeBlob("after"), "other", async () => {});
  });
  assert.equal(git("show", ":other"), "after");
  assert.equal(git("diff", "--name-only", "--", "ledger.txt"), "ledger.txt");
  assert.equal(
    await content(cwd, await snapshot(cwd), "ledger.txt"),
    "total=420",
  );
});
