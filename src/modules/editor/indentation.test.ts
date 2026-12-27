import { errorWithMessage } from "../../../test/errorWithMessage.ts";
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
    await expect(indentation(worktree, "app.ts")).rejects.toThrow(
      errorWithMessage(/リンク/),
    );
  },
);

it("エディターのインデントに近い設定を優先し、タブの幅と上限を扱う", async ({
  onTestFinished,
}) => {
  const worktree = await mkdtemp(join(tmpdir(), "grove-indentation-"));
  onTestFinished(() => rm(worktree, { recursive: true, force: true }));
  await mkdir(join(worktree, "src"));
  await writeFile(
    join(worktree, ".editorconfig"),
    "root = true\n[*]\nindent_style = space\nindent_size = 4\n",
  );
  await writeFile(
    join(worktree, "src", ".editorconfig"),
    "[*.ts]\nindent_style = tab\nindent_size = tab\ntab_width = 16\n" +
      "[*.js]\nindent_size = 17\n",
  );
  expect(await indentation(worktree, "src/main.ts")).toEqual({
    tabSize: 16,
    insertSpaces: false,
  });
  expect(await indentation(worktree, "src/main.js")).toEqual({
    tabSize: undefined,
    insertSpaces: true,
  });
  expect(await indentation(worktree, "src/main.rs")).toEqual({
    tabSize: 4,
    insertSpaces: true,
  });
});
