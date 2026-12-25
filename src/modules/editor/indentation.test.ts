import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { indentation } from "./indentation.ts";

it(
  "EditorConfigの探索が作業ツリーの親へ抜けず、外を指すリンクも拒否する",
  {
    skip: process.platform === "win32",
  },
  async ({ onTestFinished }) => {
    const parent = await mkdtemp(join(tmpdir(), "grove-indentation-"));
    onTestFinished(() => rm(parent, { recursive: true, force: true }));
    const worktree = join(parent, "worktree");
    await mkdir(worktree);
    const outside = join(parent, ".editorconfig");
    await writeFile(outside, "[*]\nindent_size = 8\n");
    expect((await indentation(worktree, "app.ts")).tabSize).toBeUndefined();
    await symlink(outside, join(worktree, ".editorconfig"));
    await expect(indentation(worktree, "app.ts")).rejects.toThrow(/リンク/);
  },
);
