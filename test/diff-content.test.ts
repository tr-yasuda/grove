import { test } from "vitest";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile, mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { content } from "../src/git.ts";

test(
  "Gitのファイルモードに応じて差分の内容を読み分け、バイナリとサイズ上限を超えるファイルを拒否する",
  {
    skip: process.platform === "win32",
  },
  async (context) => {
    const cwd = await mkdtemp(join(tmpdir(), "grove-diff-"));
    context.onTestFinished(() => rm(cwd, { recursive: true, force: true }));
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    git("init", "-q");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "-c",
      "commit.gpgSign=false",
      "commit",
      "--allow-empty",
      "-qm",
      "base",
    );
    const commit = git("rev-parse", "HEAD");
    await mkdir(join(cwd, "folder"));
    await writeFile(join(cwd, "folder/file\t\n.txt"), "text");
    await writeFile(join(cwd, "binary"), Buffer.from([1, 0, 2]));
    await writeFile(join(cwd, "too-large"), "x".repeat(8 * 1024 * 1024 + 1));
    await symlink("binary", join(cwd, "ref"));
    git("add", "-A");
    git("update-index", "--add", "--cacheinfo", `160000,${commit},nested`);
    const tree = git("write-tree");
    assert.equal(await content(cwd, tree, "missing"), "");
    assert.equal(await content(cwd, tree, "folder"), "");
    assert.equal(await content(cwd, tree, "folder/file\t\n.txt"), "text");
    assert.equal(await content(cwd, tree, "ref"), "binary");
    assert.equal(
      await content(cwd, tree, "nested"),
      `Subproject commit ${commit}\n`,
    );
    await assert.rejects(content(cwd, tree, "binary"), /バイナリ/);
    await assert.rejects(content(cwd, tree, "too-large"), /8 MiB/);
  },
);
