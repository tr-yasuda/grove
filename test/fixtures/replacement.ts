import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi, type TestContext } from "vitest";
import { Service } from "../../src/service.ts";
import { testGitIdentity } from "./gitIdentity.ts";

export async function replacementSession({ onTestFinished }: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "grove-replace-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  const database = join(root, "sessions.db");
  let service = new Service(database, () => {});
  async function close() {
    await service.shutdown();
    service.store.db.close();
  }
  onTestFinished(async () => {
    await close();
    vi.unstubAllEnvs();
    rmSync(root, { force: true, recursive: true });
  });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, "registered.txt"), "ready\n");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  const session = await service.api.create(repo, "置換");
  return {
    service,
    session,
    root,
    repo,
    database,
    restart: async () => {
      await close();
      service = new Service(database, () => {});
      return service.api;
    },
  };
}
