import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "../../src/service.ts";
import { testGitIdentity } from "./gitIdentity.ts";

export const path = "-設定\t差分.txt";
export const other = "もう1つの競合.txt";
export const stageOnly = "ステージ済み.txt";
export const resolved = "設定=両方確認\n";

export async function createConflictFixture({
  markerSize = 7,
  deleteIncoming = false,
  executable = false,
  binary = false,
  preamble = "",
} = {}) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-conflict-resolution-"));
  const repo = join(scratch, "repo");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  const priorWorktrees = process.env.ADE_WORKTREES;
  async function close() {
    if (priorWorktrees === undefined) delete process.env.ADE_WORKTREES;
    else process.env.ADE_WORKTREES = priorWorktrees;
    try {
      await service.shutdown();
    } finally {
      service.store.db.close();
      await rm(scratch, { recursive: true, force: true });
    }
  }
  process.env.ADE_WORKTREES = join(scratch, "trees");
  try {
    await mkdir(repo);
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", ["--literal-pathspecs", ...args], {
        cwd,
        encoding: "utf8",
      });
    git(repo, "init", "-qb", "main", "--template=");
    git(repo, "config", "rerere.enabled", "false");
    git(repo, "config", "core.autocrlf", "false");
    await writeFile(
      join(repo, ".gitattributes"),
      `*.txt conflict-marker-size=${markerSize}\n`,
    );
    await writeFile(join(repo, stageOnly), "元の内容\n");

    async function commitFiles(cwd: string, value: string, remove = false) {
      if (remove) await rm(join(cwd, path));
      else
        await writeFile(
          join(cwd, path),
          binary ? "\0" + value : preamble + value,
          {
            mode: executable ? 0o755 : 0o644,
          },
        );
      await writeFile(join(cwd, other), value);
      git(cwd, "add", "-A");
      git(cwd, ...testGitIdentity, "commit", "-qm", value.trim());
    }
    await commitFiles(repo, "元の内容\n");
    const session = await service.api.create(repo, "競合の解消");
    const another = await service.api.create(repo, "別の作業ツリー");
    git(repo, "switch", "-qc", "incoming");
    await commitFiles(repo, "取り込み側\n", deleteIncoming);
    git(repo, "switch", "-q", "main");
    for (const cwd of [session.cwd, another.cwd]) {
      await commitFiles(cwd, "現在の側\n");
      assert.throws(() => git(cwd, ...testGitIdentity, "merge", "incoming"), {
        status: 1,
      });
    }
    await writeFile(join(repo, path), "元の作業ツリーの未保存の変更\n");
    const rootIndex = join(repo, ".git", "index");
    const originalIndex = await readFile(rootIndex);
    const sessionGit = (...args: string[]) => git(session.cwd, ...args);
    const conflicts = () => sessionGit("ls-files", "--unmerged", "-z");
    const checkOriginal = async () => {
      assert.deepEqual(await readFile(rootIndex), originalIndex);
      assert.equal(
        await readFile(join(repo, path), "utf8"),
        "元の作業ツリーの未保存の変更\n",
      );
    };
    return {
      service,
      session,
      another,
      sessionGit,
      git,
      conflicts,
      checkOriginal,
      close,
      index: sessionGit(
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "index",
      ).trim(),
      file: join(session.cwd, path),
    };
  } catch (error) {
    await close();
    throw error;
  }
}
