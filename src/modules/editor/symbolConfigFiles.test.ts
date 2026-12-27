import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { readSymbolConfigFile } from "./symbolConfigFiles.ts";

test("設定への経路にリンクがある場合はリンク先の設定の有無にかかわらず拒否する", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-symbol-config-"));
  try {
    const worktree = join(scratch, "worktree");
    const sibling = join(scratch, "sibling");
    await mkdir(worktree);
    await mkdir(sibling);
    await symlink(sibling, join(worktree, "link"), "dir");
    await writeFile(join(sibling, "tsconfig.json"), "{}");
    await writeFile(join(worktree, "plain-file"), "ordinary");
    expect(await readSymbolConfigFile(worktree, "link/tsconfig.json")).toEqual({
      status: "unreadable",
    });
    expect(
      await readSymbolConfigFile(worktree, "link/nested/tsconfig.json"),
    ).toEqual({
      status: "unreadable",
    });
    expect(
      await readSymbolConfigFile(worktree, "nested/tsconfig.json"),
    ).toEqual({
      status: "missing",
    });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
