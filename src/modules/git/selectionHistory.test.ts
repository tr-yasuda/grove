import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { selectionHistory } from "./selectionHistory.ts";

let directory: string;

function git(...args: string[]) {
  return execFileSync("git", args, {
    cwd: directory,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trimEnd();
}

function commit(subject: string, body: string | Buffer, path = "example.txt") {
  writeFileSync(join(directory, path), body);
  git("add", "--", path);
  git("commit", "-qm", subject);
  return git("rev-parse", "HEAD");
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "grove-selection-history-"));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "履歴の著者");
  git("config", "user.email", "history@example.invalid");
  git("config", "commit.gpgSign", "false");
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

test("選択行を書き換えたコミットとその範囲の差分を返す", async () => {
  const root = commit("作成", "前文\n初稿\n共通行\n後文\n");
  const tip = commit("変更", "前文\n改稿\n共通行\n後文も変更\n");

  const history = await selectionHistory(
    directory,
    tip,
    "example.txt",
    2,
    2,
    new AbortController().signal,
  );

  expect(history).toMatchObject({
    tip,
    shallow: false,
    limited: false,
    commits: [
      {
        id: tip,
        date: git("show", "-s", "--format=%aI", tip),
        author: "履歴の著者",
        authorEmail: "history@example.invalid",
        subject: "変更",
      },
      { id: root, subject: "作成" },
    ],
  });
  expect(history.commits[0].patch).toContain("-初稿\n+改稿\n");
  expect(history.commits[0].patch).not.toContain("後文");
  expect(history.commits[1].patch).toContain("+初稿\n");
});

test("パッチの出力上限を超えたときは完全に読めたコミットだけを返す", async () => {
  commit("大きな変更", "a".repeat(2 * 1024 * 1024) + "\n");
  commit("短縮", "初稿\n");
  const tip = commit("小さな変更", "改稿\n");

  const history = await selectionHistory(
    directory,
    tip,
    "example.txt",
    1,
    1,
    new AbortController().signal,
  );

  expect(history.limited).toBe(true);
  expect(history.commits.map(({ id }) => id)).toEqual([tip]);
  expect(history.commits[0].patch).toContain("-初稿\n+改稿\n");
});

test("コミットの上限を超えたときは先頭150件を返す", async () => {
  const changes = Array.from({ length: 151 }, (_, index) => {
    const line = String(index);
    return [
      "commit refs/heads/main",
      `committer History <history@example.invalid> ${1_700_000_000 + index} +0000`,
      `data ${line.length}`,
      line,
      "M 100644 inline example.txt",
      `data ${line.length + 1}`,
      line,
      "",
    ].join("\n");
  });
  execFileSync("git", ["fast-import", "--quiet"], {
    cwd: directory,
    input: changes.join("\n") + "\n",
    stdio: ["pipe", "pipe", "pipe"],
  });
  const tip = git("rev-parse", "HEAD");

  const history = await selectionHistory(
    directory,
    tip,
    "example.txt",
    1,
    1,
    new AbortController().signal,
  );

  expect(history.limited).toBe(true);
  expect(history.commits.map(({ subject }) => subject)).toEqual(
    Array.from({ length: 150 }, (_, index) => String(150 - index)),
  );
});

test("改名前の選択行をたどり、行の移動と無関係な変更を履歴から除く", async () => {
  const root = commit("作成", "前文\n初稿\n共通行\n後文\n");
  const edited = commit("選択行の改稿", "前文\n改稿\n共通行\n後文\n");
  commit("選択行より前に挿入", "見出し\n前文\n改稿\n共通行\n後文\n");
  const renamed = "変更:新しい\nファイル.txt";
  git("mv", "example.txt", renamed);
  git("commit", "-qm", "改名");
  const tip = commit(
    "選択行と離れた変更",
    "見出し\n前文\n改稿\n共通行\n別の後文\n",
    renamed,
  );

  writeFileSync(join(directory, ".gitattributes"), "*.txt diff=history\n");
  git("config", "diff.history.command", "sh -c 'touch driver-ran'");
  git("config", "diff.history.textconv", "sh -c 'touch driver-ran'");
  git("config", "diff.orderFile", "別の作業ツリーにしかない順序ファイル");
  git("config", "log.follow", "true");
  git("config", "diff.renames", "false");
  const status = git("status", "--porcelain");

  const history = await selectionHistory(
    directory,
    tip,
    renamed,
    3,
    3,
    new AbortController().signal,
  );

  expect(history.commits.map(({ id }) => id)).toEqual([edited, root]);
  expect(history.commits[0].patch).toContain("-初稿\n+改稿\n");
  expect(git("rev-parse", "HEAD")).toBe(tip);
  expect(git("status", "--porcelain")).toBe(status);
  expect(existsSync(join(directory, "driver-ran"))).toBe(false);
});

test("競合の解消を記録したマージと両親の選択行の変更を返す", async () => {
  const root = commit("作成", "元の行\n共通行\n");
  git("branch", "topic");
  const main = commit("main で変更", "main の行\n共通行\n");
  git("switch", "topic");
  const topic = commit("topic で変更", "topic の行\n共通行\n");
  git("switch", "main");
  expect(() => git("merge", "--no-ff", "topic")).toThrow(
    /git merge --no-ff topic/,
  );
  expect(git("rev-parse", "MERGE_HEAD")).toBe(topic);
  expect(git("ls-files", "--unmerged", "--", "example.txt")).not.toBe("");
  const tip = commit("競合を解消", "解消後の行\n共通行\n");

  const history = await selectionHistory(
    directory,
    tip,
    "example.txt",
    1,
    1,
    new AbortController().signal,
  );

  expect(history.commits).toHaveLength(4);
  expect(history.commits[0]).toMatchObject({ id: tip, patch: "" });
  expect(history.commits.at(-1)?.id).toBe(root);
  expect(new Set(history.commits.slice(1, 3).map(({ id }) => id))).toEqual(
    new Set([main, topic]),
  );
});

test("浅いクローンから取得した履歴であることを示す", async () => {
  commit("作成", "元の行\n");
  const tip = commit("変更", "新しい行\n");
  git("clone", "-q", "--depth=1", pathToFileURL(directory).href, "浅いコピー");

  const history = await selectionHistory(
    join(directory, "浅いコピー"),
    tip,
    "example.txt",
    1,
    1,
    new AbortController().signal,
  );

  expect(history.shallow).toBe(true);
  expect(history.limited).toBe(false);
  expect(history.commits.map(({ id }) => id)).toEqual([tip]);
});

test.each([
  { label: "NUL", bytes: Buffer.from([0]) },
  { label: "不正な UTF-8", bytes: Buffer.from([0xff]) },
])(
  "過去のパッチに $label がある場合に読み取れないことを知らせる",
  async ({ bytes }) => {
    writeFileSync(join(directory, ".gitattributes"), "*.txt diff\n");
    git("add", ".gitattributes");
    commit(
      "テキストとして扱うファイルを作成",
      Buffer.concat([bytes, Buffer.from("\n")]),
    );
    const tip = commit("テキストに書き換え", "書き換え後\n");

    const latest = commit("追記", "書き換え後の修正\n");
    const { commits } = await selectionHistory(
      directory,
      latest,
      "example.txt",
      1,
      1,
      new AbortController().signal,
    );
    expect(commits[0].patch).toContain("+書き換え後の修正");
    expect(commits[1]).toMatchObject({ id: tip, patch: null });
    expect(commits[2].patch).toBeNull();
  },
);

test("過去の Git オブジェクトが欠けている場合は読み込みの失敗を知らせる", async () => {
  const root = commit("作成", "元の行\n");
  const blob = git("rev-parse", `${root}:example.txt`);
  const tip = commit("変更", "新しい行\n");
  rmSync(join(directory, ".git", "objects", blob.slice(0, 2), blob.slice(2)));

  await expect(
    selectionHistory(
      directory,
      tip,
      "example.txt",
      1,
      1,
      new AbortController().signal,
    ),
  ).rejects.toThrow("選択範囲の Git 履歴を読み込めません");
});

test("選択範囲の履歴の読み込みを取り消せる", async () => {
  const tip = commit("作成", "選択行\n");
  const controller = new AbortController();
  const pending = selectionHistory(
    directory,
    tip,
    "example.txt",
    1,
    1,
    controller.signal,
  );
  controller.abort();

  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});

test("制限時間に達した場合は利用者による中止と区別する", async () => {
  const tip = commit("初稿", "初稿\n");
  using deadline = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(AbortSignal.abort());
  await expect(
    selectionHistory(
      directory,
      tip,
      "example.txt",
      1,
      1,
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ name: "TimeoutError" });
  expect(deadline).toHaveBeenCalledWith(15000);
});

test("差分を抑止する属性があっても読み取れる本文の選択行を表示する", async () => {
  writeFileSync(join(directory, ".gitattributes"), "*.txt -diff\n");
  const tip = commit("設定", "対象\n");
  const result = await selectionHistory(
    directory,
    tip,
    "example.txt",
    1,
    1,
    new AbortController().signal,
  );
  expect(result.commits[0].patch).toContain("+対象");
});
