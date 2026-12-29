import { execFileSync } from "node:child_process";
import {
  stat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { selectSources } from "./api.ts";
import { withPinnedGit } from "./gitView.ts";
import { testGitIdentity } from "../../../test/fixtures/gitIdentity.ts";

it.each(["sha1", "sha256"])(
  "%s の置換と差分順を引き継ぎ、元の参照やオブジェクトを独立して扱う",
  async (format) => {
    const root = await mkdtemp(join(tmpdir(), "grove-impact-git-test-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const repo = join(root, "repo\nname");
    await mkdir(repo);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repo }).toString().trim();
    git("init", "--quiet", `--object-format=${format}`);
    const objectLength = format === "sha1" ? 40 : 64;
    const modules = join(repo, ".gitmodules");
    await writeFile(modules, '[submodule "dep"]\n path = dep\n ignore = all\n');
    await writeFile(join(repo, "a.ts"), "old a\n");
    await writeFile(join(repo, "b.ts"), "old b\n");
    git("add", ".");
    git(
      "update-index",
      "--add",
      "--cacheinfo",
      `160000,${"a".repeat(objectLength)},dep`,
    );
    const before = git("write-tree");
    git(
      "update-ref",
      "HEAD",
      git(...testGitIdentity, "commit-tree", before, "-m", "Initial"),
    );
    const original = git("rev-parse", `${before}:a.ts`);
    await writeFile(join(repo, "a.ts"), "new a\n");
    await writeFile(join(repo, "b.ts"), "new b\n");
    git("add", ".");
    git(
      "update-index",
      "--add",
      "--cacheinfo",
      `160000,${"b".repeat(objectLength)},dep`,
    );
    const after = git("write-tree");
    const blob = (input: string) =>
      execFileSync("git", ["hash-object", "-w", "--stdin"], {
        cwd: repo,
        input,
      })
        .toString()
        .trim();
    const saved = blob("saved a\n");
    const temporary = blob("temporary a\n");
    const missing = execFileSync("git", ["mktree", "--missing"], {
      cwd: repo,
      input: `100644 blob ${"f".repeat(original.length)}\tmissing.ts\n`,
    })
      .toString()
      .trim();
    git("replace", original, saved);
    await writeFile(join(repo, "order\nfile"), "b.ts\na.ts\n");
    git("config", "diff.orderFile", "order\nfile");

    const view = await withPinnedGit(repo, async (read) => {
      const path = (await read(["rev-parse", "--absolute-git-dir"]))
        .toString()
        .trim();
      try {
        git("replace", "-f", original, temporary);
        expect(git("cat-file", "blob", original)).toBe("temporary a");
        expect((await read(["cat-file", "blob", original])).toString()).toBe(
          "saved a\n",
        );
        expect(
          (await read(["diff", "--name-only", before, after, "--"])).toString(),
        ).toBe("b.ts\na.ts\n");
        const listing = await read(["ls-tree", "-rlz", missing]);
        expect(() => selectSources(listing)).toThrow(
          "解析に必要な Git オブジェクトが手元にありません。",
        );
      } finally {
        git("replace", "-f", original, saved);
      }
      return path;
    });
    expect(view).not.toBe(join(repo, ".git"));
    await expect(stat(view)).rejects.toMatchObject({ code: "ENOENT" });
    expect(git("cat-file", "blob", original)).toBe("saved a");
    await writeFile(
      modules,
      '[submodule "dep"]\n path = dep\n ignore = none\n',
    );
    git("add", ".gitmodules");
    await unlink(modules);
    const indexPath = git(
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index",
    );
    for (const fromHead of [false, true]) {
      if (fromHead) git("update-index", "--force-remove", "--", ".gitmodules");
      const savedIndex = await readFile(indexPath);
      await withPinnedGit(repo, async (read) => {
        const actual = await read(["diff", "--name-only", before, after, "--"]);
        expect(actual.toString().trim()).toBe(
          git("diff", "--name-only", before, after, "--"),
        );
        expect(actual.toString()).toBe(
          fromHead ? "b.ts\na.ts\n" : "b.ts\na.ts\ndep\n",
        );
      });
      expect(await readFile(indexPath)).toEqual(savedIndex);
    }
    await writeFile(modules, '[submodule "dep=one"]\n path = dep\n');
    git("config", "submodule.dep=one.ignore", "all");
    await writeFile(join(repo, ".git/info/attributes"), "*.ts -diff\n");
    await withPinnedGit(repo, async (read) => {
      const diff = ["diff", "--name-only", before, after, "--"];
      expect(git(...diff)).toBe("b.ts\na.ts");
      expect((await read(diff)).toString()).toBe("b.ts\na.ts\n");
      const args = ["check-attr", "diff", "--", "a.ts"];
      expect(git(...args)).toBe("a.ts: diff: unset");
      expect((await read(args)).toString()).toBe("a.ts: diff: unset\n");
    });
    git("config", "core.useReplaceRefs", "false");
    await withPinnedGit(repo, async (read) => {
      expect((await read(["cat-file", "blob", original])).toString()).toBe(
        "old a\n",
      );
    });
  },
);
