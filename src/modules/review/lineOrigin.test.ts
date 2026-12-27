import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, type TestContext } from "vitest";
import { testGitIdentity } from "../../../test/fixtures/gitIdentity.ts";
import {
  commitOriginPatch,
  lineOrigin,
  type LineOriginSelection,
} from "./lineOrigin.ts";

function repository(onTestFinished: TestContext["onTestFinished"]) {
  const cwd = mkdtempSync(join(tmpdir(), "grove-review-origin-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const write = (path: string, text: string) =>
    writeFileSync(join(cwd, path), text);
  const tree = () => {
    git("add", "-A");
    return git("write-tree");
  };
  function commit(subject: string) {
    tree();
    git(...testGitIdentity, "commit", "-qm", subject);
    return git("rev-parse", "HEAD");
  }
  git("init", "-q");
  return { cwd, git, write, tree, commit };
}

it("未コミットの追加ファイルと履歴にある変更後の行を区別する", async ({
  onTestFinished,
}) => {
  const { cwd, write, tree, commit } = repository(onTestFinished);
  const path = "billing.txt";
  write(path, "original\n");
  const base = commit("Initial rule");
  write(path, "current\n");
  const head = commit("Updated rule");
  write("extra.txt", "draft without an ending newline");
  const target = tree();
  const selection: LineOriginSelection = {
    base,
    target,
    head,
    path,
    oldPath: path,
    side: "new",
    line: 1,
    code: "current",
  };
  await expect(lineOrigin(cwd, selection)).resolves.toMatchObject({
    kind: "commit",
    commit: head,
    path,
    line: 1,
    subject: "Updated rule",
  });
  const extra = {
    ...selection,
    path: "extra.txt",
    oldPath: "extra.txt",
    code: "draft without an ending newline",
  };
  await expect(lineOrigin(cwd, extra)).resolves.toEqual({
    kind: "uncommitted",
  });
  await expect(lineOrigin(cwd, { ...extra, side: "old" })).resolves.toEqual({
    kind: "unavailable",
  });
});

it("BOM は行の抜粋に含めず、本文の末尾や Git とエディターで異なる行番号は照合しない", async ({
  onTestFinished,
}) => {
  const { cwd, write, commit, tree } = repository(onTestFinished);
  const path = "rules.txt";
  write(path, "Old\n");
  const base = commit("Initial text");
  write(path, "\uFEFFNew\r\nSecond\n");
  const head = commit("Add a BOM");
  const target = tree();
  const selection: LineOriginSelection = {
    base,
    target,
    head,
    path,
    oldPath: path,
    side: "new",
    line: 1,
    code: "New",
  };
  await expect(lineOrigin(cwd, selection)).resolves.toMatchObject({
    kind: "commit",
    commit: head,
    path,
    line: 1,
  });
  for (const line of [0, 1.5, 3, 4]) {
    await expect(
      lineOrigin(cwd, { ...selection, line, code: "" }),
    ).resolves.toEqual({ kind: "unavailable" });
  }
  write(path, "New\rSecond\n");
  await expect(
    lineOrigin(cwd, { ...selection, target: tree() }),
  ).resolves.toEqual({ kind: "unavailable" });
});

it("変更後の同じ行が HEAD にあっても、その版の行番号をエディターと照合できなければ由来を返さない", async ({
  onTestFinished,
}) => {
  const { cwd, write, tree, commit } = repository(onTestFinished);
  const path = "rules.txt";
  write(path, "old header\nstable\n");
  const base = commit("Initial");
  write(path, "header with\rbare return\nstable\n");
  const head = commit("Use bare return");
  write(path, "header cleaned up\nstable\n");
  await expect(
    lineOrigin(cwd, {
      base,
      target: tree(),
      head,
      path,
      oldPath: path,
      side: "new",
      line: 2,
      code: "stable",
    }),
  ).resolves.toEqual({ kind: "unavailable" });
});

it("スナップショットの旧側にコミットを割り当てず、存在しない版や削除済みの新側も拒否する", async ({
  onTestFinished,
}) => {
  const { cwd, git, write, tree, commit } = repository(onTestFinished);
  const path = "rules.txt";
  write(path, "original\n");
  const head = commit("Initial");
  const base = tree();
  git("rm", path);
  const target = tree();
  const selection: LineOriginSelection = {
    base,
    target,
    head,
    path,
    oldPath: path,
    side: "old",
    line: 1,
    code: "original",
  };
  await expect(lineOrigin(cwd, selection)).resolves.toEqual({
    kind: "snapshot",
  });
  await expect(lineOrigin(cwd, { ...selection, side: "new" })).resolves.toEqual(
    { kind: "unavailable" },
  );
  await expect(
    lineOrigin(cwd, { ...selection, target: "f".repeat(target.length) }),
  ).resolves.toEqual({ kind: "unavailable" });
});

it("最初のコミットは空の履歴との差分を返し、タグの ID をコミットとして表示しない", async ({
  onTestFinished,
}) => {
  const { cwd, git, write, commit } = repository(onTestFinished);
  write("rules.txt", "First version\n");
  const id = commit("Initial");
  const patch = await commitOriginPatch(cwd, id);
  expect(patch.parent).toBeUndefined();
  expect(patch.truncated).toBe(false);
  expect(patch.text).toContain("--- /dev/null\n+++ b/rules.txt\n");
  expect(patch.text).toContain("\n+First version\n");
  git(...testGitIdentity, "tag", "-a", "review", "-m", "Review");
  const tag = git("rev-parse", "refs/tags/review");
  await expect(commitOriginPatch(cwd, tag)).rejects.toThrow(
    errorWithMessage("コミットの差分を読み込めません。"),
  );
});

it("リンクを通常ファイルに置き換えてもリンク先の履歴を新しい本文へ割り当てない", async ({
  onTestFinished,
}) => {
  const { cwd, write, tree, commit } = repository(onTestFinished);
  write("other.txt", "rule\n");
  symlinkSync("other.txt", join(cwd, "selected.txt"));
  const head = commit("Store a link");
  unlinkSync(join(cwd, "selected.txt"));
  write("selected.txt", "rule\n");
  const target = tree();
  const selection: LineOriginSelection = {
    base: head,
    target,
    head,
    path: "selected.txt",
    oldPath: "selected.txt",
    side: "new",
    line: 1,
    code: "rule",
  };
  await expect(lineOrigin(cwd, selection)).resolves.toEqual({
    kind: "uncommitted",
  });
  await expect(
    lineOrigin(cwd, { ...selection, side: "old", code: "other.txt" }),
  ).resolves.toEqual({ kind: "unavailable" });
});
