import {
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  realpath,
  link,
  symlink,
  truncate,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "vitest";
import { selectedBinaryVersion } from "./selectedBinary.ts";
test("選んだ通常ファイルだけを許可し、変更されたサイズ・リンク・上限超過を拒む", async ({
  onTestFinished,
}) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "grove-bytes-")));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "input");
  await writeFile(file, "");
  expect(await selectedBinaryVersion(file, 0)).toMatch(/^[0-9a-f]{64}$/u);
  await writeFile(file, Buffer.from([0, 255]));
  expect(await selectedBinaryVersion(file, 0)).toBeUndefined();
  expect(await selectedBinaryVersion(file, 2)).toMatch(/^[0-9a-f]{64}$/u);
  expect(await selectedBinaryVersion(file, 3)).toBeUndefined();
  await mkdir(join(dir, "folder"));
  await symlink(file, join(dir, "alias"));
  await symlink(dir, join(dir, "parent"));
  for (const path of [
    join(dir, "alias"),
    join(dir, "parent", "input"),
    dir,
    join(dir, "missing"),
    "relative",
    false,
    {},
  ])
    expect(await selectedBinaryVersion(path, 2)).toBeUndefined();
  for (const size of [undefined, "2", 2.5, -1, NaN])
    expect(await selectedBinaryVersion(file, size)).toBeUndefined();
  await truncate(file, 8388608);
  expect(await selectedBinaryVersion(file, 8388608)).toMatch(/^[0-9a-f]{64}$/u);
  await truncate(file, 8388609);
  expect(await selectedBinaryVersion(file, 8388609)).toBeUndefined();
  await truncate(file, 2);
  await link(file, join(dir, "hard"));
  expect(await selectedBinaryVersion(file, 2)).toBeUndefined();
});
test.skipIf(process.platform !== "linux")(
  "公称サイズが0でもデータを返すファイルを空と判定しない",
  async () => {
    expect(await selectedBinaryVersion("/proc/uptime", 0)).toBeUndefined();
  },
);
test("利用者が選択した通常ファイルの版を読み取り専用で検査する", async ({
  onTestFinished,
}) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "grove-bytes-")));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, ".git");
  await writeFile(file, "ab");
  const first = await selectedBinaryVersion(file, 2);
  expect(first).toMatch(/^[0-9a-f]{64}$/u);
  expect(await selectedBinaryVersion(file, 2)).toBe(first);
});
