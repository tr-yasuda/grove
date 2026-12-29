import { execFileSync } from "node:child_process";
import {
  link,
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  committedLiquibaseInput,
  MAX_LIQUIBASE_FILE_BYTES,
  worktreeLiquibaseInput,
} from "./inputs.ts";

let cwd: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "grove-liquibase-input-"));
  await mkdir(join(cwd, "db"));
});
afterEach(async () => rm(cwd, { recursive: true, force: true }));

it("作業ツリー内の通常ファイルを読み、確定前に上書きとファイルの出現を検出する", async () => {
  const input = worktreeLiquibaseInput(cwd, new AbortController().signal);
  await writeFile(join(cwd, "db/root.xml"), "<databaseChangeLog/>");
  expect(await input.read("db/root.xml")).toBe("<databaseChangeLog/>");
  expect(await input.read("missing/root.xml")).toBeUndefined();
  expect(await input.read("db/new.yaml")).toBeUndefined();
  await expect(input.verify()).resolves.toBeUndefined();
  await writeFile(join(cwd, "db/new.yaml"), "databaseChangeLog: []");
  await expect(input.verify()).rejects.toMatchObject({ kind: "inputChanged" });
  const captured = worktreeLiquibaseInput(cwd, new AbortController().signal);
  await captured.read("db/root.xml");
  await rename(join(cwd, "db"), join(cwd, "old-db"));
  await mkdir(join(cwd, "db"));
  await writeFile(join(cwd, "db/root.xml"), "<databaseChangeLog/>");
  await expect(captured.verify()).rejects.toMatchObject({
    kind: "inputChanged",
  });
});

it("ディレクトリー・シンボリックリンク・ハードリンク・入れ子の Git を入力にしない", async () => {
  const input = worktreeLiquibaseInput(cwd, new AbortController().signal);
  await symlink("missing", join(cwd, "linked"));
  await symlink("../missing.xml", join(cwd, "db/link.xml"));
  await writeFile(join(cwd, "db/regular.xml"), "text");
  await link(join(cwd, "db/regular.xml"), join(cwd, "db/hard.xml"));
  await mkdir(join(cwd, "db/dir.xml"));
  for (const path of [
    "linked/a.xml",
    "db/link.xml",
    "db/hard.xml",
    "db/dir.xml",
    "db/regular.xml/a.xml",
  ]) {
    await expect(input.read(path)).rejects.toMatchObject({
      kind: "unsafePath",
    });
  }
  await mkdir(join(cwd, "db/.git"));
  await expect(input.read("db/regular.xml")).rejects.toMatchObject({
    kind: "unsafePath",
  });
});

it("作業ツリーと Git にある大きすぎる入力を内容の読み込み前に拒否する", async () => {
  const signal = new AbortController().signal;
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  await writeFile(
    join(cwd, "db/large.xml"),
    Buffer.alloc(MAX_LIQUIBASE_FILE_BYTES + 1, "a"),
  );
  await writeFile(join(cwd, "db/root.xml"), "<databaseChangeLog/>");
  await symlink("root.xml", join(cwd, "db/link.xml"));
  git("init", "-qb", "main", "--template=");
  git("add", ".");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "Fixture",
  );
  const base = committedLiquibaseInput(cwd, git("rev-parse", "HEAD"), signal);
  await expect(base("db/root.xml")).resolves.toBe("<databaseChangeLog/>");
  await expect(base("db/link.xml")).rejects.toMatchObject({
    kind: "unsafePath",
  });
  await expect(base("db/link.xml/root.xml")).rejects.toMatchObject({
    kind: "unsafePath",
  });
  await expect(base("db/missing.xml")).resolves.toBeUndefined();
  await expect(base("absent/dir/root.xml")).resolves.toBeUndefined();
  await expect(base("db/large.xml")).rejects.toMatchObject({ kind: "limit" });
  await expect(
    worktreeLiquibaseInput(cwd, signal).read("db/large.xml"),
  ).rejects.toMatchObject({ kind: "limit" });
});

it("同じ階層の参照を読み終えた後に見つかった入れ子の Git と新規ファイルを検出する", async () => {
  const signal = new AbortController().signal;
  const input = worktreeLiquibaseInput(cwd, signal);
  await writeFile(join(cwd, "db/change.xml"), "test");
  await input.read("db/change.xml");
  await mkdir(join(cwd, "db/.git"));
  await expect(input.verify()).rejects.toMatchObject({ kind: "inputChanged" });
  const second = worktreeLiquibaseInput(cwd, signal);
  expect(await second.read("new/path.xml")).toBeUndefined();
  await mkdir(join(cwd, "new"));
  await writeFile(join(cwd, "new/path.xml"), "created later");
  await expect(second.verify()).rejects.toMatchObject({ kind: "inputChanged" });
});
