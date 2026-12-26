import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import { Service } from "../src/service.ts";
import * as gitCli from "../src/modules/git/cli.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

test("別セッションの版を開けず、Git が記録時の属性を照合できない版は比較だけできる", async ({
  onTestFinished,
}) => {
  const scratch = mkdtempSync(join(tmpdir(), "grove-file-history-"));
  const repository = join(scratch, "repo");
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  onTestFinished(async () => {
    try {
      await service.shutdown();
    } finally {
      service.store.db.close();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      rmSync(scratch, { recursive: true, force: true });
    }
  });
  mkdirSync(repository);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  writeFileSync(join(repository, "estimate.txt"), "Base\n");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");

  const current = await service.api.create(repository, "見積を更新する");
  const other = await service.api.create(repository, "別の見積");
  writeFileSync(join(current.cwd, "estimate.txt"), "Owned checkpoint\n");
  writeFileSync(join(other.cwd, "estimate.txt"), "Other checkpoint\n");
  const ownedRevision = (await service.api.inspect(current.id)).rev;
  const otherRevision = (await service.api.inspect(other.id)).rev;
  assert.notEqual(ownedRevision, otherRevision);
  assert.deepEqual(
    await service.api.checkpointFile(current.id, ownedRevision, "estimate.txt"),
    {
      exists: true,
      text: "Owned checkpoint\n",
      blocked: undefined,
    },
  );
  assert.deepEqual(
    await service.api.checkpointFile(other.id, otherRevision, "estimate.txt"),
    {
      exists: true,
      text: "Other checkpoint\n",
      blocked: undefined,
    },
  );
  await assert.rejects(
    service.api.checkpointFile(current.id, otherRevision, "estimate.txt"),
    /このセッションのチェックポイント/,
  );
  await assert.rejects(
    service.api.checkCheckpointReplacement(
      current.id,
      otherRevision,
      "estimate.txt",
    ),
    /このセッションのチェックポイント/,
  );
  const runGit = gitCli.git;
  vi.spyOn(gitCli, "git").mockImplementation((cwd, args, ...rest) => {
    if (
      args.includes("check-attr") &&
      args.some((arg) => arg.startsWith("--source="))
    )
      return Promise.reject(Error("unknown option: source"));
    return runGit(cwd, args, ...rest);
  });
  assert.deepEqual(
    await service.api.checkpointFile(current.id, ownedRevision, "estimate.txt"),
    { exists: true, text: "Owned checkpoint\n", blocked: "unchecked" },
  );
  assert.deepEqual(
    await service.api.checkCheckpointReplacement(
      current.id,
      ownedRevision,
      "estimate.txt",
    ),
    { disk: "Owned checkpoint\n", transformed: undefined },
  );
});
