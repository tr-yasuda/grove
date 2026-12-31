import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test, type TestContext } from "vitest";
import { commitHistoryChanges, searchCommitHistory } from "./commitHistory.ts";
import { testGitIdentity } from "../../../test/fixtures/gitIdentity.ts";

function repository({ onTestFinished }: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "grove-code-history-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", [...testGitIdentity, ...args], {
      cwd,
      encoding: "utf8",
    }).trim();
  const write = (path: string, text: string) =>
    writeFileSync(join(cwd, path), text);
  const commit = (subject: string) => {
    git("add", "-A");
    git("commit", "-qm", subject);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  return { cwd, git, write, commit };
}

test("コードを追加したコミットを履歴から探せる", async (context) => {
  const { cwd, write, commit } = repository(context);
  write("example.ts", "const needle = 1;\n");
  const matches = commit("コードを追加");
  write("other.ts", "const unrelated = 1;\n");
  const tip = commit("別のコードを追加");

  const criteria = {
    tip,
    query: "",
    author: "",
    path: null,
    code: { text: "needle", mode: "lines" as const },
  };
  const result = await searchCommitHistory(
    cwd,
    criteria,
    null,
    new AbortController().signal,
  );

  assert.deepEqual(
    result.commits.map(({ id }) => id),
    [matches],
  );
});

test("マージは第一親と比べ、第二親側のコミットもたどる", async (context) => {
  const { cwd, git, write, commit } = repository(context);
  git("commit", "--allow-empty", "-qm", "root");
  git("switch", "-qc", "topic");
  write("topic.txt", "needleTopic\n");
  write("notes.txt", "notes\n");
  const topic = commit("topic");
  git("switch", "-q", "main");
  write("main.txt", "needleMain\n");
  const main = commit("main");
  git("merge", "--no-ff", "--quiet", "topic", "-m", "merge");
  const tip = git("rev-parse", "HEAD");
  git("config", "diff.orderFile", "missing-order-file");
  const signal = new AbortController().signal;
  const code = { text: "needle", mode: "lines" as const };

  const result = await searchCommitHistory(
    cwd,
    { tip, path: null, query: "", author: "", code },
    null,
    signal,
  );
  assert.equal(result.commits[0]?.id, tip);
  assert.deepEqual(
    new Set(result.commits.slice(1).map(({ id }) => id)),
    new Set([main, topic]),
  );
  const comparison = await commitHistoryChanges(cwd, tip, signal, code);
  assert.equal(comparison.kind, "comparison");
  assert.equal(comparison.before, main);
  assert.deepEqual(
    comparison.files.map(({ path }) => path),
    ["notes.txt", "topic.txt"],
  );
  assert.deepEqual(comparison.matchingPaths, ["topic.txt"]);

  const mainOnly = await searchCommitHistory(
    cwd,
    {
      tip,
      path: null,
      query: "",
      author: "",
      code: { text: "needleMain", mode: "lines" },
    },
    null,
    signal,
  );
  assert.deepEqual(
    mainOnly.commits.map(({ id }) => id),
    [main],
  );
});

test("浅いクローンの境界をコードの追加として扱わない", async (context) => {
  const { cwd, git, write, commit } = repository(context);
  write("example.ts", "const needle = 1;\n");
  commit("初回");
  write("other.ts", "const unrelated = 1;\n");
  commit("浅い境界");
  write("example.ts", "const needle = 2;\n");
  const tip = commit("コードを変更");
  const shallow = join(cwd, "shallow");
  git("clone", "-q", "--depth=2", pathToFileURL(cwd).href, shallow);

  const result = await searchCommitHistory(
    shallow,
    {
      tip,
      path: null,
      query: "",
      author: "",
      code: { text: "needle", mode: "lines" },
    },
    null,
    new AbortController().signal,
  );
  assert.equal(result.shallow, true);
  assert.deepEqual(
    result.commits.map(({ id }) => id),
    [tip],
  );
});

test("浅い境界にだけ必要な未取得の本文を読まずにコードを検索する", async (context) => {
  const { cwd, git, write, commit } = repository(context);
  write("example.ts", "const needle = 1;\n");
  write("other.ts", "const unrelated = 1;\n");
  commit("初回");
  git("commit", "--allow-empty", "-qm", "浅い境界");
  const boundary = git("rev-parse", "HEAD");
  write("example.ts", "const needle = 2;\n");
  const tip = commit("コードを変更");
  const shallow = join(cwd, "shallow");
  git("config", "uploadpack.allowFilter", "true");
  git(
    "clone",
    "-q",
    "--no-checkout",
    "--depth=2",
    "--filter=blob:none",
    pathToFileURL(cwd).href,
    shallow,
  );
  git("-C", shallow, "cat-file", "blob", `${tip}:example.ts`);
  assert.throws(() =>
    execFileSync("git", ["cat-file", "-e", `${boundary}:other.ts`], {
      cwd: shallow,
      env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" },
      stdio: "pipe",
    }),
  );

  const search = () =>
    searchCommitHistory(
      shallow,
      {
        tip,
        path: null,
        query: "",
        author: "",
        code: { text: "needle", mode: "lines" },
      },
      null,
      new AbortController().signal,
    );
  await assert.rejects(search(), { message: "Git の履歴を読み込めません。" });
  git("-C", shallow, "cat-file", "blob", `${boundary}:example.ts`);
  const result = await search();
  assert.equal(result.shallow, true);
  assert.deepEqual(
    result.commits.map(({ id }) => id),
    [tip],
  );
});

test("graft が親を書き換えていても保存された第一親で検索する", async (context) => {
  const { cwd, git, write, commit } = repository(context);
  git("commit", "--allow-empty", "-qm", "root");
  const root = git("rev-parse", "HEAD");
  write("example.ts", "needle\n");
  const added = commit("コードを追加");
  git("commit", "--allow-empty", "-qm", "変更なし");
  const tip = git("rev-parse", "HEAD");
  writeFileSync(join(cwd, ".git", "info", "grafts"), `${tip} ${root}\n`);
  const signal = new AbortController().signal;

  const result = await searchCommitHistory(
    cwd,
    {
      tip,
      path: null,
      query: "",
      author: "",
      code: { text: "needle", mode: "lines" },
    },
    null,
    signal,
  );
  assert.deepEqual(
    result.commits.map(({ id }) => id),
    [added],
  );
});

test("記号と前後の空白をそのまま検索し、出現数が同じ行編集を区別する", async (context) => {
  const { cwd, write, commit } = repository(context);
  const literal = " 日本語 [x] (a+b)^$.*?|{2} \\ ";
  write("example.ts", `start${literal}end\n`);
  const root = commit("追跡対象");
  write("example.ts", `updated${literal}end\n`);
  const changedLine = commit("追跡対象");
  write("other.ts", literal.trim());
  const tip = commit("空白を除いた文字列");
  const signal = new AbortController().signal;
  const criteria = { tip, path: null, query: "", author: "" };
  const search = (mode: "lines" | "count") =>
    searchCommitHistory(
      cwd,
      { ...criteria, code: { text: literal, mode } },
      null,
      signal,
    );

  assert.deepEqual(
    (await search("lines")).commits.map(({ id }) => id),
    [changedLine, root],
  );
  assert.deepEqual(
    (await search("count")).commits.map(({ id }) => id),
    [root],
  );
  const detail = await commitHistoryChanges(cwd, root, signal, {
    text: literal,
    mode: "count",
  });
  assert.equal(detail.kind, "comparison");
  assert.equal(detail.root, true);
  assert.deepEqual(detail.matchingPaths, ["example.ts"]);
});

test("改名だけを除外し、改名での変更は新パス、削除は旧パスで返す", async (context) => {
  const { cwd, git, write, commit } = repository(context);
  const contents = "unchanged context\n".repeat(25);
  write("old.txt", contents + "needle\n");
  const root = commit("初回");
  git("mv", "old.txt", "renamed.txt");
  commit("改名のみ");
  git("mv", "renamed.txt", "changed.txt");
  write("changed.txt", contents + "needle added\nneedle\n");
  const renameWithEdit = commit("改名と編集");
  git("rm", "-q", "changed.txt");
  const tip = commit("削除");
  const signal = new AbortController().signal;
  const code = { text: "needle", mode: "count" as const };
  const result = await searchCommitHistory(
    cwd,
    { tip, path: null, query: "", author: "", code },
    null,
    signal,
  );
  assert.deepEqual(
    result.commits.map(({ id }) => id),
    [tip, renameWithEdit, root],
  );
  const renamed = await commitHistoryChanges(cwd, renameWithEdit, signal, code);
  assert.equal(renamed.kind, "comparison");
  assert.deepEqual(renamed.matchingPaths, ["changed.txt"]);
  const deleted = await commitHistoryChanges(cwd, tip, signal, code);
  assert.equal(deleted.kind, "comparison");
  assert.deepEqual(deleted.matchingPaths, ["changed.txt"]);
});

test("コード条件と件名の両方でページを絞り、条件が変わると続きの表示を止める", async (context) => {
  const { cwd, git } = repository(context);
  const contents = "needle alternate\n";
  const commits = Array.from({ length: 152 }, (_, index) => {
    const subject = index === 151 ? "別件" : `対象 ${index}`;
    return [
      "commit refs/heads/main",
      `committer Test <test@example.org> ${1_700_000_000 + index} +0000`,
      `data ${Buffer.byteLength(subject)}`,
      subject,
      `M 100644 inline file-${index}.txt`,
      `data ${Buffer.byteLength(contents)}`,
      contents,
      "",
    ].join("\n");
  });
  execFileSync("git", ["fast-import", "--quiet"], {
    cwd,
    input: commits.join("\n"),
  });
  const tip = git("rev-parse", "HEAD");
  const signal = new AbortController().signal;
  const criteria = {
    tip,
    path: null,
    query: "対象",
    author: "",
    code: { text: "needle", mode: "lines" as const },
  };
  const first = await searchCommitHistory(cwd, criteria, null, signal);
  assert.equal(first.commits.length, 150);
  assert.equal(first.commits[0]?.subject, "対象 150");
  assert.ok(first.next);
  const next = await searchCommitHistory(cwd, criteria, first.next, signal);
  assert.deepEqual(
    next.commits.map(({ subject }) => subject),
    ["対象 0"],
  );
  assert.equal(next.next, null);

  for (const code of [
    { text: "alternate", mode: "lines" },
    { text: "needle", mode: "count" },
  ] as const) {
    const invalid = await searchCommitHistory(
      cwd,
      { ...criteria, code },
      first.next,
      signal,
    );
    assert.equal(invalid.changed, true);
    assert.deepEqual(invalid.commits, []);
    assert.equal(invalid.next, null);
  }
});

test("検索後に一致ファイルの一つが読めなくなっても、検索語を漏らさず全変更を確認できる", async (context) => {
  const { cwd, git, write, commit } = repository(context);
  git("commit", "--allow-empty", "-qm", "root");
  write("example.ts", "needle\n");
  write("other.ts", "use(needle)\n");
  const tip = commit("コードを追加");
  const signal = new AbortController().signal;
  const code = { text: "needle", mode: "lines" } as const;
  const original = await commitHistoryChanges(cwd, tip, signal, code);
  assert.equal(original.kind, "comparison");
  assert.deepEqual(original.matchingPaths, ["example.ts", "other.ts"]);
  const blob = git("rev-parse", `${tip}:example.ts`);
  rmSync(join(cwd, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
  const result = await commitHistoryChanges(cwd, tip, signal, code);
  assert.equal(result.kind, "comparison");
  assert.deepEqual(result.files, original.files);
  assert.equal(result.matchingPaths, undefined);
  assert.ok(!JSON.stringify(result).includes(code.text));
});

test("UTF-8 でない一致ファイルを通常の差分と同じパス表記で返す", async (context) => {
  const { cwd, git } = repository(context);
  execFileSync("git", ["fast-import", "--quiet"], {
    cwd,
    input: [
      "commit refs/heads/main",
      "committer Test <test@example.org> 1700000000 +0000",
      "data 4",
      "root",
      'M 100644 inline "bad\\377.txt"',
      "data 7",
      "needle",
      "",
      "",
    ].join("\n"),
  });
  const tip = git("rev-parse", "HEAD");
  const signal = new AbortController().signal;
  const comparison = await commitHistoryChanges(cwd, tip, signal, {
    text: "needle",
    mode: "lines",
  });
  assert.equal(comparison.kind, "comparison");
  assert.deepEqual(
    comparison.files.map(({ unsupportedLabel }) => unsupportedLabel),
    ["bad\\xff.txt"],
  );
  assert.deepEqual(comparison.matchingUnsupportedLabels, ["bad\\xff.txt"]);
  assert.deepEqual(comparison.matchingPaths, []);
});
