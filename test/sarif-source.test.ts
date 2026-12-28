import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

it("同じリポジトリの到達可能な版から通常ファイルだけを読み、任意の参照を拒否する", async () => {
  const temp = await mkdtemp(join(tmpdir(), "grove-sarif-source-"));
  const repository = join(temp, "repository");
  await mkdir(repository);
  const original = process.env.ADE_WORKTREES;
  process.env.ADE_WORKTREES = join(temp, "trees");
  const service = new Service(join(temp, "sessions.sqlite"), () => {});
  try {
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository, encoding: "utf8" }).trim();
    git("init", "-qb", "main", "--template=");
    git("remote", "add", "origin", "git@github.com:example/project.git");
    git(
      "remote",
      "add",
      "other",
      "ssh://alice@git.example.invalid/team/project.git",
    );
    git(
      "remote",
      "add",
      "absolute",
      "owner@git.example.invalid:/absolute/project.git",
    );
    git(
      "remote",
      "add",
      "relative",
      "owner@git.example.invalid:relative/project.git",
    );
    await writeFile(join(repository, "source"), "analysed source\n");
    await writeFile(
      join(repository, "converted"),
      "line with a Git transformation\n",
    );
    await writeFile(join(repository, ".gitattributes"), "converted ident\n");
    await symlink("source", join(repository, "linked"));
    git("add", "source", "linked", "converted", ".gitattributes");
    git(...testGitIdentity, "commit", "-qm", "解析時");
    const revision = git("rev-parse", "HEAD");
    const tree = git("rev-parse", "HEAD^{tree}");
    const orphan = git(
      ...testGitIdentity,
      "commit-tree",
      tree,
      "-m",
      "ブランチに未登録の版",
    );
    const { id, cwd } = await service.api.create(repository, "SARIF 閲覧");
    await writeFile(join(cwd, "source"), "current source\n");
    await writeFile(join(cwd, ".gitattributes"), "source ident\n");
    const recorded = {
      kind: "recorded",
      revision,
      repositoryUri: "https://github.com/example/project",
    } as const;
    await expect(
      service.api.sarifSource(id, "source", recorded),
    ).resolves.toEqual({ text: "analysed source\n" });
    await expect(
      service.api.sarifSource(id, "source", {
        ...recorded,
        repositoryUri: "https://github.com/example/other",
      }),
    ).resolves.toEqual({ unavailable: "repository" });
    const other = "ssh://alice@git.example.invalid/team/project.git";
    await expect(
      service.api.sarifSource(id, "source", {
        ...recorded,
        repositoryUri: other,
      }),
    ).resolves.toEqual({ text: "analysed source\n" });
    await expect(
      service.api.sarifSource(id, "source", {
        ...recorded,
        repositoryUri: "ssh://owner@git.example.invalid/absolute/project.git",
      }),
    ).resolves.toEqual({ text: "analysed source\n" });
    for (const repositoryUri of [
      other.replace("alice", "bob"),
      other.slice(0, -4),
      "ssh://owner@git.example.invalid/relative/project.git",
    ]) {
      await expect(
        service.api.sarifSource(id, "source", { ...recorded, repositoryUri }),
      ).resolves.toEqual({ unavailable: "repository" });
    }
    for (const unavailable of [orphan, tree, "a".repeat(revision.length)]) {
      await expect(
        service.api.sarifSource(id, "source", {
          ...recorded,
          revision: unavailable,
        }),
      ).resolves.toEqual({ unavailable: "revision" });
    }
    await expect(
      service.api.sarifSource(id, "linked", recorded),
    ).resolves.toEqual({ unavailable: "symlink" });
    await expect(
      service.api.sarifSource(id, "missing", recorded),
    ).resolves.toEqual({ unavailable: "missing" });
    await expect(
      service.api.sarifSource(id, "converted", recorded),
    ).resolves.toEqual({ unavailable: "transformed" });
  } finally {
    await service.shutdown();
    service.store.db.close();
    if (original === undefined) delete process.env.ADE_WORKTREES;
    else process.env.ADE_WORKTREES = original;
    await rm(temp, { recursive: true, force: true });
  }
});
