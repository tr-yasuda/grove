import { execFileSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, type TestContext } from "vitest";
import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { testGitIdentity } from "../../../test/fixtures/gitIdentity.ts";
import { lineAuthors } from "./lineAuthors.ts";

function repository(
  onTestFinished: TestContext["onTestFinished"],
  objectFormat = "sha1",
) {
  const cwd = mkdtempSync(join(tmpdir(), "grove-line-authors-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const write = (path: string, content: string) =>
    writeFileSync(join(cwd, path), content);
  function commit(subject: string) {
    git("add", "-A");
    git(
      ...testGitIdentity,
      "commit",
      "-qm",
      subject,
      "--date=2026-01-02T03:04:05+09:00",
    );
    return git("rev-parse", "HEAD");
  }
  git("init", "-q", `--object-format=${objectFormat}`);
  return { cwd, git, write, commit };
}

it("固定した版の指定行を並べ、同じコミットが担当する離れた行も元の行番号で返す", async ({
  onTestFinished,
}) => {
  const { cwd, write, commit } = repository(onTestFinished);
  const path = "rules.txt";
  write(path, "削除する行\n残す行1\n残す行2\n変更前\n残す行3\n");
  const root = commit("最初の版");
  write(path, "残す行1\n残す行2\n変更後\n残す行3\n");
  const tip = commit("ルールを変更");
  write(path, "別の本文\n");
  commit("別の変更");
  write(path, "未コミットの本文\n");
  write(".mailmap", "別名 <test@example.org>\n");

  const metadata = {
    kind: "commit",
    path,
    author: "Test",
    authoredAt: Date.UTC(2026, 0, 1, 18, 4, 5),
  };
  const original = { ...metadata, commit: root, subject: "最初の版" };
  await expect(
    lineAuthors(cwd, tip, path, 1, 4, new AbortController().signal),
  ).resolves.toEqual([
    { ...original, line: 2 },
    { ...original, line: 3 },
    {
      ...metadata,
      commit: tip,
      line: 3,
      subject: "ルールを変更",
      previous: { commit: root, path },
    },
    { ...original, line: 5 },
  ]);
});

it("作業ツリーの別名が Shift_JIS でもコミットに記録された変更者を返す", async ({
  onTestFinished,
}) => {
  const { cwd, write, commit } = repository(onTestFinished);
  write("rules.txt", "本文\n");
  const tip = commit("追加");
  writeFileSync(
    join(cwd, ".mailmap"),
    Buffer.concat([
      Buffer.from([0x95, 0xca, 0x96, 0xbc]),
      Buffer.from(" <test@example.org>\n"),
    ]),
  );
  await expect(
    lineAuthors(cwd, tip, "rules.txt", 1, 1, new AbortController().signal),
  ).resolves.toMatchObject([{ author: "Test", commit: tip }]);
});

it("古いコミットの著者名に UTF-8 以外のバイトがあっても本文の由来を保持する", async ({
  onTestFinished,
}) => {
  const { cwd, write, git } = repository(onTestFinished);
  write("rules.txt", "text\n");
  git("add", ".");
  const tree = git("write-tree");
  const input = Buffer.from(
    `tree ${tree}\nauthor André <a@example.invalid> 1730000000 +0000\ncommitter Test <b@example.invalid> 1730000000 +0000\n\nInitial\n`,
    "latin1",
  );
  const tip = execFileSync(
    "git",
    ["hash-object", "-t", "commit", "-w", "--stdin"],
    { cwd, input, encoding: "utf8" },
  ).trim();
  await expect(
    lineAuthors(cwd, tip, "rules.txt", 1, 1, new AbortController().signal),
  ).resolves.toMatchObject([
    { author: "Andr�", commit: tip, subject: "Initial" },
  ]);
});

it("SHA-256 の改名をたどり、日本語と改行を含む元のパスと親のパスを復号する", async ({
  onTestFinished,
}) => {
  const { cwd, git, write, commit } = repository(onTestFinished, "sha256");
  const oldPath = "元の名前\n規則.txt";
  const path = "新しい名前\t規則.txt";
  write(
    oldPath,
    "最初の共通行\n変更前の行\n次の長い共通行\n再変更前の行\n最後の共通行\n",
  );
  const root = commit("最初の規則");
  git("mv", "--", oldPath, path);
  write(
    path,
    "最初の共通行\n変更後の行\n次の長い共通行\n再変更後の行\n最後の共通行\n",
  );
  const tip = commit("移動と変更");
  const rows = await lineAuthors(
    cwd,
    tip,
    path,
    2,
    4,
    new AbortController().signal,
  );
  const previous = { commit: root, path: oldPath };
  expect(rows).toMatchObject([
    { kind: "commit", commit: tip, path, line: 2, previous },
    { kind: "commit", commit: root, path: oldPath, line: 3 },
    { kind: "commit", commit: tip, path, line: 4, previous },
  ]);
});

it("履歴が途切れた行だけを浅い境界として返す", async ({ onTestFinished }) => {
  const { cwd, git, write, commit } = repository(onTestFinished);
  const path = "rules.txt";
  write(path, "行1\n行2\n行3\n");
  const root = commit("最初の版");
  write(path, "行1\n行2変更\n行3\n");
  commit("古い変更");
  write(path, "行1\n行2変更\n行3変更\n");
  const tip = commit("新しい変更");
  const signal = new AbortController().signal;
  await expect(
    lineAuthors(cwd, tip, path, 1, 1, signal),
  ).resolves.toMatchObject([{ kind: "commit", commit: root, path, line: 1 }]);

  const shallow = join(cwd, "shallow");
  git("clone", "-q", "--no-local", "--depth=2", ".", shallow);
  await expect(
    lineAuthors(shallow, tip, path, 1, 3, signal),
  ).resolves.toMatchObject([
    { kind: "shallow" },
    { kind: "shallow" },
    { kind: "commit", commit: tip, path, line: 3 },
  ]);
});

it("置換参照、graft、除外指定、テキスト変換があっても固定したコミットの履歴を使う", async ({
  onTestFinished,
}) => {
  const { cwd, git, write, commit } = repository(onTestFinished);
  const path = "rules.txt";
  write(".gitattributes", "rules.txt diff=custom\n");
  write(path, "行1\n行2\n");
  const root = commit("最初の版");
  write(path, "行1\n行2変更\n");
  const tip = commit("変更後");
  const signal = new AbortController().signal;
  const expected = [
    { kind: "commit", commit: root, path, line: 1 },
    { kind: "commit", commit: tip, path, line: 2 },
  ];

  git("replace", tip, root);
  await expect(
    lineAuthors(cwd, tip, path, 1, 2, signal),
  ).resolves.toMatchObject(expected);
  git("replace", "-d", tip);
  write(".git/info/grafts", `${tip}\n`);
  await expect(
    lineAuthors(cwd, tip, path, 1, 2, signal),
  ).resolves.toMatchObject(expected);
  write(".git/info/grafts", "");
  write("ignored.txt", `${tip}\n`);
  git("config", "blame.ignoreRevsFile", "ignored.txt");
  git("config", "diff.custom.textconv", "false");
  await expect(
    lineAuthors(cwd, tip, path, 1, 2, signal),
  ).resolves.toMatchObject(expected);
});

it("部分クローンに古い本文がなければ自動取得せず、由来の取得を失敗させる", async ({
  onTestFinished,
}) => {
  const { cwd, git, write, commit } = repository(onTestFinished);
  const path = "rules.txt";
  write(path, "残す行\n変更前\n");
  const root = commit("最初の版");
  const oldBlob = git("rev-parse", `${root}:${path}`);
  write(path, "残す行\n変更後\n");
  const tip = commit("新しい版");
  git("config", "uploadpack.allowFilter", "true");
  git("config", "uploadpack.allowAnySHA1InWant", "true");
  git("clone", "-q", "--no-local", "--filter=blob:none", ".", "partial");
  const localObjects = () =>
    git(
      "-C",
      "partial",
      "cat-file",
      "--batch-all-objects",
      "--batch-check=%(objectname)",
    ).split("\n");
  expect(localObjects()).not.toContain(oldBlob);
  await expect(
    lineAuthors(
      join(cwd, "partial"),
      tip,
      path,
      1,
      2,
      new AbortController().signal,
    ),
  ).rejects.toThrow(errorWithMessage(/Command failed: git .* blame /));
  expect(localObjects()).not.toContain(oldBlob);
});

it("行番号の範囲や固定コミット・ファイルが無効な場合と、取り消した操作を拒否する", async ({
  onTestFinished,
}) => {
  const { cwd, git, write, commit } = repository(onTestFinished);
  const path = "rules.txt";
  write(path, "1行だけ\n".repeat(100));
  const tip = commit("100 行");
  const signal = new AbortController().signal;
  const invalidRanges = [
    [0, 1],
    [1.5, 2],
    [2, 1],
    [1, 101],
  ];
  for (const [first, last] of invalidRanges)
    await expect(
      lineAuthors(cwd, tip, path, first, last, signal),
    ).rejects.toThrow(errorWithMessage("Git の行の範囲を指定してください。"));
  await expect(lineAuthors(cwd, tip, path, 100, 101, signal)).rejects.toThrow(
    errorWithMessage("Git の行の由来を読み取れません。"),
  );
  await expect(lineAuthors(cwd, tip, path, 101, 101, signal)).rejects.toThrow(
    errorWithMessage(/Command failed: git .* blame /),
  );
  await expect(
    lineAuthors(cwd, tip, path, 1, 100, signal),
  ).resolves.toHaveLength(100);
  await expect(lineAuthors(cwd, "HEAD", path, 1, 1, signal)).rejects.toThrow(
    errorWithMessage("Git オブジェクト ID は省略せずに指定してください。"),
  );
  await expect(
    lineAuthors(cwd, "f".repeat(40), path, 1, 1, signal),
  ).rejects.toThrow(errorWithMessage(/Command failed: git .* rev-parse /));
  const tree = git("rev-parse", "HEAD^{tree}");
  await expect(lineAuthors(cwd, tree, path, 1, 1, signal)).rejects.toThrow(
    errorWithMessage(/Command failed: git .* rev-parse /),
  );
  git(...testGitIdentity, "tag", "-a", "--no-sign", "-m", "固定版", "fixed");
  const tag = git("rev-parse", "refs/tags/fixed");
  await expect(lineAuthors(cwd, tag, path, 1, 1, signal)).rejects.toThrow(
    errorWithMessage("Git のコミットを指定してください。"),
  );
  await expect(
    lineAuthors(cwd, tip, "../rules.txt", 1, 1, signal),
  ).rejects.toThrow(
    errorWithMessage("作業ツリー内の相対パスを指定してください。"),
  );
  await expect(
    lineAuthors(cwd, tip, "missing.txt", 1, 1, signal),
  ).rejects.toThrow(errorWithMessage(/Command failed: git .* blame /));
  const canceled = new AbortController();
  const result = lineAuthors(cwd, tip, path, 1, 1, canceled.signal);
  canceled.abort();
  await expect(result).rejects.toHaveProperty("name", "AbortError");
});

it("UTF-8 で読めない旧名は表示だけに使い、改名後の変更と古い行の著者を残す", async ({
  onTestFinished,
}) => {
  const { cwd, write, commit } = repository(onTestFinished);
  const old = Buffer.concat([
    Buffer.from(join(cwd, "old")),
    Buffer.from([255]),
    Buffer.from(".txt"),
  ]);
  writeFileSync(old, "one\ntwo\nthree\nfour\n");
  const root = commit("before");
  renameSync(old, join(cwd, "now.txt"));
  write("now.txt", "one\nchanged\nthree\nfour\n");
  const tip = commit("after");
  const [first, second] = await lineAuthors(
    cwd,
    tip,
    "now.txt",
    1,
    2,
    new AbortController().signal,
  );
  expect(first).toMatchObject({
    kind: "commit",
    author: "Test",
    commit: root,
    path: '"old\\377.txt"',
    unsupportedPath: true,
  });
  expect(second).toMatchObject({
    kind: "commit",
    author: "Test",
    commit: tip,
    path: "now.txt",
    previous: { commit: root, path: '"old\\377.txt"', unsupportedPath: true },
  });
});
