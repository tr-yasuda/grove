import { errorWithMessage } from "./errorWithMessage.ts";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test, vi } from "vitest";
import { Service } from "../src/service.ts";

test("同一パスの未コミット変更と HEAD 間の競合を区別し、index・参照・作業ファイルを変更しない", async (context) => {
  const root = mkdtempSync(join(tmpdir(), "grove overlaps "));
  const repo = join(root, "project");
  mkdirSync(repo);
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  const service = new Service(":memory:", () => {});
  context.onTestFinished(() => {
    service.store.db.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });
  function git(cwd: string, ...args: string[]) {
    return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  }
  git(repo, "init", "-q");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "user.email", "test@example.org");
  git(repo, "config", "commit.gpgSign", "false");
  const path = "theme\ncolour";
  writeFileSync(join(repo, path), "base\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "init");
  const left = await service.api.create(repo, "左");
  const right = await service.api.create(repo, "右");
  const compare = service.api.compareWorktrees;
  await expect(compare(left.id, left.id)).rejects.toThrow(
    errorWithMessage(/異なる/),
  );
  service.store.add({ ...right, id: "foreign", repo: root, cwd: root });
  await expect(compare(left.id, "foreign")).rejects.toThrow(
    errorWithMessage(/同一/),
  );
  writeFileSync(join(left.cwd, path), "dark\n");
  writeFileSync(join(right.cwd, path), "light\n");
  const untracked = "新規";
  for (const tree of [left, right])
    writeFileSync(join(tree.cwd, untracked), "new");
  git(left.cwd, "add", path);
  const before = git(left.cwd, "write-tree");
  const pending = compare(left.id, right.id);
  await expect(compare(right.id, left.id)).rejects.toThrow(
    errorWithMessage(/比較中/),
  );
  const uncommitted = await pending;
  expect(uncommitted.overlap.paths.sort()).toEqual([path, untracked].sort());
  expect(uncommitted.merge.status).toBe("clean");
  expect(git(left.cwd, "write-tree")).toBe(before);
  for (const tree of [left, right]) git(tree.cwd, "commit", "-qam", "theme");
  const refs = git(repo, "show-ref");
  const conflict = await compare(left.id, right.id);
  expect(conflict.merge).toEqual({
    status: "conflict",
    count: 1,
    paths: [path],
  });
  expect(git(repo, "show-ref")).toBe(refs);
  expect(readFileSync(join(left.cwd, path), "utf8")).toBe("dark\n");
  expect(readFileSync(join(right.cwd, path), "utf8")).toBe("light\n");
  expect(git(right.cwd, "ls-files", "-u")).toBe("");
  rmSync(join(git(left.cwd, "rev-parse", "--absolute-git-dir"), "grove-owner"));
  await expect(compare(left.id, right.id)).rejects.toThrow(
    errorWithMessage(/所有情報/),
  );
});
