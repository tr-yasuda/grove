import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "../test/fixtures/gitIdentity.ts";

export async function replayScriptConfirmations(expected: readonly unknown[]) {
  const scratch = await mkdtemp(
    join(await realpath(tmpdir()), "grove-run-model-"),
  );
  const previousWorktrees = process.env.ADE_WORKTREES;
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const service = new Service(join(scratch, "grove.sqlite"), () => {});
  try {
    const repo = join(scratch, "repo");
    const path = "second.sh";
    const unsupportedPath = "first.sh";
    const unsupported = "#!/bin/zsh\nexit 0";
    const source = 'printf "%s" "$1"';
    await mkdir(repo);
    await writeFile(join(repo, path), source);
    await writeFile(join(repo, unsupportedPath), unsupported);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "base");

    const { id, cwd } = await service.api.create(repo, "実行確認の照合");
    const prepare = (arg: string) =>
      service.api.prepareShellRun(id, path, {
        version: fileTextVersion(source),
        args: [arg],
      });
    let invalidated: ReturnType<typeof prepare> | undefined;
    await withWorktreeLock(cwd, async () => {
      invalidated = prepare("invalidated");
      service.api.archive(id, true);
      service.api.archive(id, false);
    });

    let superseded: ReturnType<typeof prepare> | undefined;
    let current: ReturnType<typeof prepare> | undefined;
    await withWorktreeLock(cwd, async () => {
      superseded = prepare("superseded");
      current = prepare("current");
    });

    let supersededInvalid: ReturnType<typeof prepare> | undefined;
    let afterInvalid: ReturnType<typeof prepare> | undefined;
    await withWorktreeLock(cwd, async () => {
      supersededInvalid = service.api.prepareShellRun(id, unsupportedPath, {
        version: fileTextVersion(unsupported),
        args: [],
      });
      afterInvalid = prepare("after-invalid");
    });

    const replies = await Promise.all([
      invalidated,
      superseded,
      current,
      supersededInvalid,
      afterInvalid,
    ]);
    assert.deepEqual(
      replies.map((reply) => reply?.kind),
      expected,
    );
    assert.equal(service.api.nodeRunState(id), undefined);
  } finally {
    await service.shutdown();
    service.store.db.close();
    if (previousWorktrees === undefined) delete process.env.ADE_WORKTREES;
    else process.env.ADE_WORKTREES = previousWorktrees;
    await rm(scratch, { recursive: true, force: true });
  }
}
