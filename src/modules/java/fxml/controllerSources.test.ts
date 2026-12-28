import { execFileSync } from "node:child_process";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scanFxmlControllerSources } from "./controllerSources.ts";

async function withRepository(run: (cwd: string) => Promise<void>) {
  const cwd = await mkdtemp(join(tmpdir(), "grove-fxml-scope-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd });
    await run(cwd);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

it("無視・削除された Java を除き、Unicode エスケープを含む入れ子の候補を残す", async () => {
  await withRepository(async (cwd) => {
    const tracked = join(cwd, "Removed.java");
    await writeFile(tracked, "class Outer { static class Controller {} }");
    execFileSync("git", ["add", "Removed.java"], { cwd });
    await rm(tracked);
    await writeFile(join(cwd, ".gitignore"), "Ignored.java\n");
    await writeFile(join(cwd, "Ignored.java"), "class Outer {}");
    await writeFile(join(cwd, "Unrelated.java"), "class Unrelated {}");
    await writeFile(
      join(cwd, "Candidate.java"),
      String.raw`package sample; class Ou\u0074er { static class Controller {} }`,
    );
    const scan = await scanFxmlControllerSources(
      cwd,
      "sample.Outer$Controller",
    );
    expect(scan.kind).toBe("sources");
    if (scan.kind !== "sources") throw Error("候補を読み取れませんでした。");
    expect(scan.sources.map(({ path }) => path)).toEqual(["Candidate.java"]);
  });
});

it("リンクを含む場合は作業ツリー内の宣言として扱わない", async () => {
  await withRepository(async (cwd) => {
    const actual = join(cwd, "Real.java");
    await writeFile(actual, "class Controller {}");
    await symlink(actual, join(cwd, "Alias.java"));
    expect(await scanFxmlControllerSources(cwd, "Controller")).toEqual({
      kind: "incomplete",
    });
  });
});

it("Java ソースの件数と合計サイズの上限で候補集合を確定しない", async () => {
  await withRepository(async (cwd) => {
    for (let index = 0; index < 1025; index++)
      await writeFile(join(cwd, `File${index}.java`), "");
    expect(await scanFxmlControllerSources(cwd, "Controller")).toEqual({
      kind: "projectTooLarge",
    });
  });
  await withRepository(async (cwd) => {
    const source = " ".repeat(6 * 1024 * 1024);
    for (const name of ["A.java", "B.java", "C.java"])
      await writeFile(join(cwd, name), source);
    expect(await scanFxmlControllerSources(cwd, "Controller")).toEqual({
      kind: "projectTooLarge",
    });
  });
});
