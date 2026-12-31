import { execFileSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import * as cli from "./cli.ts";
import { exclusiveCommits } from "./commitHistory.ts";

let directory: string;
const signal = new AbortController().signal;

function git(...args: string[]) {
  return execFileSync("git", args, {
    cwd: directory,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trimEnd();
}

function importCommits(branch: string, parent: string, count: number) {
  const commits = Array.from({ length: count }, (_, index) => {
    const subject = String(index + 1);
    return [
      "commit refs/heads/" + branch,
      `committer History <history@example.invalid> ${1_700_000_000 + index} +0000`,
      `data ${subject.length}`,
      subject,
      ...(index === 0 ? ["from " + parent] : []),
      "",
    ].join("\n");
  });
  execFileSync("git", ["fast-import", "--quiet"], {
    cwd: directory,
    input: commits.join("\n") + "\n",
    stdio: ["pipe", "pipe", "pipe"],
  });
  return git("rev-parse", "refs/heads/" + branch);
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "grove-exclusive-commits-"));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "履歴の著者");
  git("config", "user.email", "history@example.invalid");
  git("config", "commit.gpgSign", "false");
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

test("比較する参照の完全 ID と片側からだけたどれるコミットを返す", async () => {
  git("commit", "--allow-empty", "-qm", "共通のコミット");
  git("branch", "topic");
  git("commit", "--allow-empty", "-qm", "変更前のコミット");
  git("tag", "-a", "before", "-m", "変更前の版");
  const before = git("rev-parse", "HEAD");
  git("switch", "-q", "topic");
  git("commit", "--allow-empty", "-qm", "変更後のコミット");
  const after = git("rev-parse", "HEAD");

  const beforeHistory = await exclusiveCommits(
    directory,
    "refs/tags/before",
    "refs/heads/topic",
    "before",
    null,
    signal,
  );
  const afterHistory = await exclusiveCommits(
    directory,
    "refs/tags/before",
    "refs/heads/topic",
    "after",
    null,
    signal,
  );

  expect(beforeHistory).toMatchObject({
    before,
    after,
    commits: [
      {
        id: before,
        date: git("show", "-s", "--format=%aI", before),
        author: "履歴の著者",
        authorEmail: "history@example.invalid",
        subject: "変更前のコミット",
      },
    ],
    shallow: false,
    next: null,
  });
  expect(afterHistory).toMatchObject({
    before,
    after,
    commits: [{ id: after, subject: "変更後のコミット" }],
    shallow: false,
    next: null,
  });
});

test("参照が進んでも固定した ID の一覧を150件の次から続ける", async () => {
  git("commit", "--allow-empty", "-qm", "共通のコミット");
  const before = git("rev-parse", "HEAD");
  const after = importCommits("topic", before, 151);
  const first = await exclusiveCommits(
    directory,
    "refs/heads/main",
    "refs/heads/topic",
    "after",
    null,
    signal,
  );
  expect(first).toMatchObject({ before, after, shallow: false });
  expect(first.commits.map(({ subject }) => subject)).toEqual(
    Array.from({ length: 150 }, (_, index) => String(151 - index)),
  );
  expect(first.next).not.toBeNull();

  git("switch", "-q", "topic");
  git("commit", "--allow-empty", "-qm", "比較後のコミット");
  const next = await exclusiveCommits(
    directory,
    first.before,
    first.after,
    "after",
    first.next,
    signal,
  );
  expect(next).toMatchObject({
    before,
    after,
    commits: [{ subject: "1" }],
    next: null,
  });
  expect(next.changed).toBeUndefined();
});

test("続きの取得でブランチ名やタグ名からコミットを解決し直さない", async () => {
  git("commit", "--allow-empty", "-qm", "共通のコミット");
  const before = git("rev-parse", "HEAD");
  const after = importCommits("topic", before, 151);
  git("tag", "-a", "after", after, "-m", "変更後の版");
  const first = await exclusiveCommits(
    directory,
    before,
    after,
    "after",
    null,
    signal,
  );
  expect(first.next).not.toBeNull();

  for (const choice of [
    "refs/heads/deleted",
    "refs/heads/topic",
    "refs/tags/after",
    git("rev-parse", "refs/tags/after"),
    after.slice(0, 12),
  ]) {
    await expect(
      exclusiveCommits(directory, before, choice, "after", first.next, signal),
    ).rejects.toThrow(/コミット ID|オブジェクト ID/);
  }
});

test("両側のマージで全親をたどり、同じ変更を持つ別 ID のコミットを区別する", async () => {
  git("commit", "--allow-empty", "-qm", "共通の起点");
  git("branch", "shared");
  git("branch", "topic");
  git("switch", "-q", "shared");
  git("commit", "--allow-empty", "-qm", "両側の第一親以外からたどれるコミット");
  git("switch", "-q", "-c", "topic-parent");
  git("commit", "--allow-empty", "-qm", "変更後の第二親");
  const topicParent = git("rev-parse", "HEAD");

  git("switch", "-q", "main");
  git("commit", "--allow-empty", "-qm", "変更前の起点");
  const mainBase = git("rev-parse", "HEAD");
  writeFileSync(join(directory, "example.txt"), "同じ変更\n");
  git("add", "example.txt");
  git("commit", "-qm", "ファイルを追加");
  const original = git("rev-parse", "HEAD");
  git("merge", "--no-ff", "-qm", "変更前の統合", "shared");
  const before = git("rev-parse", "HEAD");

  git("switch", "-q", "topic");
  git("commit", "--allow-empty", "-qm", "変更後の起点");
  const topicBase = git("rev-parse", "HEAD");
  git("cherry-pick", original);
  const picked = git("rev-parse", "HEAD");
  git("merge", "--no-ff", "-qm", "変更後の統合", "topic-parent");
  const after = git("rev-parse", "HEAD");

  const beforeHistory = await exclusiveCommits(
    directory,
    before,
    after,
    "before",
    null,
    signal,
  );
  const afterHistory = await exclusiveCommits(
    directory,
    before,
    after,
    "after",
    null,
    signal,
  );
  expect(beforeHistory.commits.map(({ id }) => id).sort()).toEqual(
    [before, original, mainBase].sort(),
  );
  expect(afterHistory.commits.map(({ id }) => id).sort()).toEqual(
    [after, picked, topicBase, topicParent].sort(),
  );
});

test("カーソルを取得した各側の ID と方向を照合する", async () => {
  git("commit", "--allow-empty", "-qm", "共通のコミット");
  const before = git("rev-parse", "HEAD");
  const after = importCommits("topic", before, 151);
  git("commit", "--allow-empty", "-qm", "変更前の別のコミット");
  const differentBefore = git("rev-parse", "HEAD");
  const first = await exclusiveCommits(
    directory,
    before,
    after,
    "after",
    null,
    signal,
  );
  const cursor = first.next;
  if (!cursor) throw Error("次のページのカーソルがありません。");

  const otherBefore = await exclusiveCommits(
    directory,
    differentBefore,
    after,
    "after",
    cursor,
    signal,
  );
  const reversed = await exclusiveCommits(
    directory,
    after,
    before,
    "before",
    null,
    signal,
  );
  if (!reversed.next) throw Error("逆向きの次のページのカーソルがありません。");
  const otherAfter = await exclusiveCommits(
    directory,
    after,
    differentBefore,
    "before",
    reversed.next,
    signal,
  );
  const swapped = await exclusiveCommits(
    directory,
    after,
    before,
    "before",
    cursor,
    signal,
  );
  const wrongBoundary = await exclusiveCommits(
    directory,
    before,
    after,
    "after",
    { ...cursor, boundary: after },
    signal,
  );
  const wrongPosition = await exclusiveCommits(
    directory,
    before,
    after,
    "after",
    { ...cursor, position: cursor.position - 1 },
    signal,
  );
  for (const page of [
    otherBefore,
    otherAfter,
    swapped,
    wrongBoundary,
    wrongPosition,
  ]) {
    expect(page).toMatchObject({ commits: [], next: null, changed: true });
  }
});

test("同じ参照を両側に指定すると同じ完全 ID と空の一覧を返す", async () => {
  git("commit", "--allow-empty", "-qm", "共通のコミット");
  const tip = git("rev-parse", "HEAD");
  const page = await exclusiveCommits(
    directory,
    "HEAD",
    "HEAD",
    "before",
    null,
    signal,
  );
  expect(page).toEqual({
    before: tip,
    after: tip,
    commits: [],
    shallow: false,
    next: null,
  });
});

test("浅いクローンで未取得の版を拒否し、取得後に履歴が変わると追記を止める", async () => {
  git("commit", "--allow-empty", "-qm", "共通のコミット");
  const root = git("rev-parse", "HEAD");
  const after = importCommits("topic", root, 150);
  git("commit", "--allow-empty", "-qm", "変更前のコミット");
  const before = git("rev-parse", "HEAD");
  const shallow = join(directory, "shallow");
  git(
    "clone",
    "-q",
    "--depth=1",
    "--branch=main",
    pathToFileURL(directory).href,
    shallow,
  );
  await expect(
    exclusiveCommits(shallow, before, after, "after", null, signal),
  ).rejects.toThrow("Git オブジェクト ID は省略せずに指定してください。");
  git(
    "-C",
    shallow,
    "fetch",
    "-q",
    "origin",
    "refs/heads/topic:refs/heads/topic",
  );
  const first = await exclusiveCommits(
    shallow,
    before,
    after,
    "after",
    null,
    signal,
  );
  expect(first.shallow).toBe(true);
  expect(first.commits).toHaveLength(150);
  expect(first.next?.boundary).toBe(root);

  git("-C", shallow, "fetch", "-q", "--unshallow", "origin");
  const next = await exclusiveCommits(
    shallow,
    before,
    after,
    "after",
    first.next,
    signal,
  );
  expect(next).toMatchObject({
    commits: [],
    shallow: false,
    next: null,
    changed: true,
  });
  const restarted = await exclusiveCommits(
    shallow,
    before,
    after,
    "after",
    null,
    signal,
  );
  expect(restarted.commits).toEqual(first.commits);
  expect(restarted.next).toBeNull();
});

test("未コミットの grafts によって反対側の固有コミットを消さない", async () => {
  git("commit", "--allow-empty", "-qm", "共有");
  git("branch", "other");
  git("commit", "--allow-empty", "-qm", "固有");
  const before = git("rev-parse", "HEAD");
  git("switch", "-q", "other");
  git("commit", "--allow-empty", "-qm", "別の作業");
  const after = git("rev-parse", "HEAD");
  writeFileSync(
    join(directory, ".git/info/grafts"),
    after + " " + before + "\n",
  );
  await expect(
    exclusiveCommits(directory, before, after, "before", null, signal),
  ).resolves.toMatchObject({ commits: [{ id: before }] });
});

test("履歴の取得直前に浅い境界が追加されても共通の親を固有と判定しない", async ({
  onTestFinished,
}) => {
  git("commit", "--allow-empty", "-qm", "共通");
  git("branch", "other");
  git("commit", "--allow-empty", "-qm", "比較元");
  const before = git("rev-parse", "HEAD");
  git("switch", "-q", "other");
  git("commit", "--allow-empty", "-qm", "比較先");
  const after = git("rev-parse", "HEAD");
  const boundary = deferred<void>();
  const records = cli.gitReadLocalRecords;
  const wait = vi
    .spyOn(cli, "gitReadLocalRecords")
    .mockImplementation(async (...args) => {
      await boundary.promise;
      return records(...args);
    });
  onTestFinished(() => wait.mockRestore());
  const read = cli.gitReadLocalText;
  const changing = vi
    .spyOn(cli, "gitReadLocalText")
    .mockImplementation(async (...args) => {
      const result = await read(...args);
      if (args[1].includes("--is-shallow-repository")) {
        writeFileSync(join(directory, ".git/shallow"), before + "\n");
        boundary.resolve();
      }
      return result;
    });
  onTestFinished(() => changing.mockRestore());
  const result = await exclusiveCommits(
    directory,
    before,
    after,
    "after",
    null,
    signal,
  );
  expect(result.commits.map(({ id }) => id)).toEqual([after]);
});

test("除外側の途中の親が欠損したとき共通の祖先を片側のコミットとして返さない", async () => {
  git("commit", "--allow-empty", "-qm", "共通");
  git("branch", "other");
  git("commit", "--allow-empty", "-qm", "中間");
  const missing = git("rev-parse", "HEAD");
  git("commit", "--allow-empty", "-qm", "比較元");
  const before = git("rev-parse", "HEAD");
  git("switch", "-q", "other");
  git("commit", "--allow-empty", "-qm", "比較先");
  const after = git("rev-parse", "HEAD");
  renameSync(
    join(directory, ".git/objects", missing.slice(0, 2), missing.slice(2)),
    join(directory, "missing"),
  );
  await expect(
    exclusiveCommits(directory, before, after, "after", null, signal),
  ).rejects.toThrow(/Git/);
});
