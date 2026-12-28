import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "../../src/service.ts";

export async function createCherryPickFixture({
  conflict = false,
  objectFormat = "sha1",
}: { conflict?: boolean; objectFormat?: "sha1" | "sha256" } = {}) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-cherry-pick-fixture-"));
  const repo = join(scratch, "repo");
  const profile = join(scratch, "sessions.sqlite");
  const previousWorktrees = process.env.ADE_WORKTREES;
  process.env.ADE_WORKTREES = join(scratch, "trees");
  await mkdir(repo);
  let service = new Service(profile, () => {});
  async function closeService() {
    await service.shutdown();
    service.store.db.close();
  }
  async function close() {
    await closeService();
    if (previousWorktrees === undefined) delete process.env.ADE_WORKTREES;
    else process.env.ADE_WORKTREES = previousWorktrees;
    await rm(scratch, { recursive: true, force: true });
  }
  const gitAt = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const git = (...args: string[]) => gitAt(repo, ...args);
  try {
    git(
      "init",
      "-qb",
      "main",
      "--template=",
      "--object-format=" + objectFormat,
    );
    git("config", "commit.gpgSign", "false");
    git("config", "user.name", "Grove Test");
    git("config", "user.email", "test@example.invalid");
    const commit = (subject: string) => {
      git("add", "-A");
      git("commit", "-qm", subject);
      return git("rev-parse", "HEAD");
    };
    await writeFile(join(repo, "rates.txt"), "Base\n");
    const parent = commit("base");
    git("switch", "-qc", "incoming");
    await writeFile(join(repo, "rates.txt"), "Incoming\n");
    const incoming = commit("Adjust rates");
    git("switch", "-q", "main");
    await writeFile(
      join(repo, conflict ? "rates.txt" : "target.txt"),
      "Target\n",
    );
    const base = commit("target");
    const session = await service.api.create(repo, "Current rates");
    const preview = async (selection = "refs/heads/incoming") => {
      const token = randomUUID();
      const details = await service.api.previewCherryPick(
        session.id,
        selection,
        token,
      );
      return { ...details, token };
    };
    return {
      scratch,
      repo,
      session,
      parent,
      incoming,
      base,
      git,
      gitAt,
      close,
      preview,
      get service() {
        return service;
      },
      async restart() {
        await closeService();
        service = new Service(profile, () => {});
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
