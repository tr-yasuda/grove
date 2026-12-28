import { errorWithMessage } from "./errorWithMessage.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { settleTogether } from "../src/modules/git/settle.ts";
import { deferred } from "./deferred.ts";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { Service } from "../src/service.ts";

test("作業ツリーの再計測は未追跡・無視・未統合の変更やアーカイブを残し、所有者を再検査する", async (context) => {
  const root = mkdtempSync(join(tmpdir(), "grove inventory "));
  const repo = join(root, "repo");
  mkdirSync(repo);
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  const service = new Service(join(root, "sessions.db"), () => {});
  context.onTestFinished(() => {
    service.store.db.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });
  function git(cwd: string, ...args: string[]) {
    return execFileSync("git", [...testGitIdentity, ...args], {
      cwd,
      encoding: "utf8",
    }).trim();
  }
  git(repo, "init", "-q");
  writeFileSync(join(repo, "a"), "base");
  writeFileSync(join(repo, ".gitignore"), "ignored");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  writeFileSync(join(repo, "a"), "source edit");
  const api = service.api;
  const { id, cwd } = await api.create(repo, "作業");
  const initial = api.worktreeUsage(id);
  const refresh = api.worktreeUsage(id);
  expect(refresh).not.toBe(initial);
  for (let click = 0; click < 30; click++)
    expect(api.worktreeUsage(id)).toBe(refresh);
  const [clean, refreshed] = await Promise.all([initial, refresh]);
  expect(refreshed).toEqual(clean);
  expect(clean).toMatchObject({
    dirty: false,
    untracked: false,
    ignored: false,
    ahead: 0,
    lastActivity: null,
  });
  expect(clean.usageKiB).toBeTypeOf("number");
  git(cwd, "commit", "-qm", "second", "--allow-empty");
  writeFileSync(join(cwd, "a"), "staged");
  git(cwd, "add", "a");
  writeFileSync(join(cwd, "a"), "unstaged");
  writeFileSync(join(cwd, "ignored"), Buffer.alloc(128 * 1024, 1));
  symlinkSync(root, join(cwd, "link\n!! ignored"));
  service.store.log(id, "user", "sample");
  api.archive(id, true);
  const before = git(cwd, "write-tree");
  const changed = await api.worktreeUsage(id);
  expect(changed).toMatchObject({
    dirty: true,
    untracked: true,
    ignored: true,
    ahead: 1,
  });
  expect(changed.lastActivity).toBeTypeOf("number");
  expect(changed.usageKiB).toBeGreaterThanOrEqual(128);
  expect(git(cwd, "write-tree")).toBe(before);
  expect(readFileSync(join(cwd, "a"), "utf8")).toBe("unstaged");
  expect(readFileSync(join(repo, "a"), "utf8")).toBe("source edit");
  expect(api.list()[0].archived).toBe(1);
  expect(api.detail(id).points).toHaveLength(0);
  const admin = git(cwd, "rev-parse", "--absolute-git-dir");
  rmSync(join(admin, "grove-owner"));
  await expect(api.worktreeUsage(id)).rejects.toThrow(
    errorWithMessage(/所有情報/),
  );
});

test("並行計測の一部が失敗しても他の処理が終わるまで枠を解放しない", async () => {
  const sibling = deferred<void>();
  const done = vi.fn();
  const scan = settleTogether([
    Promise.reject(Error("git")),
    sibling.promise,
  ]).catch(done);
  await new Promise((resolve) => setImmediate(resolve));
  expect(done).not.toHaveBeenCalled();
  sibling.resolve(undefined);
  await scan;
  expect(done).toHaveBeenCalledExactlyOnceWith(Error("git"));
});
