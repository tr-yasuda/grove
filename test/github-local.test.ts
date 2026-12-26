import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "vitest";
import {
  commit,
  localInfo,
  push,
  pushToPull,
} from "../src/modules/github/local.ts";
import { SessionRegistration } from "../src/modules/provisioning/registration.ts";
import { Store } from "../src/store.ts";

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trimEnd();
}

async function fixture(context: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "grove github local "));
  const previous = process.env.ADE_WORKTREES;
  process.env.ADE_WORKTREES = join(directory, "worktrees");
  const store = new Store(":memory:");
  context.onTestFinished(() => {
    store.db.close();
    if (previous === undefined) delete process.env.ADE_WORKTREES;
    else process.env.ADE_WORKTREES = previous;
    rmSync(directory, { recursive: true, force: true });
  });
  const repo = join(directory, "repo");
  git(directory, "init", "-qb", "main", repo);
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "user.email", "test@example.org");
  git(repo, "config", "commit.gpgSign", "false");
  writeFileSync(join(repo, "work.txt"), "base\n");
  git(repo, "add", "work.txt");
  git(repo, "commit", "-qm", "base");
  const session = await new SessionRegistration(store).create(repo, "PR fixes");
  return { directory, repo, session, cwd: session.cwd };
}

test("確認した index の内容だけをセッションでコミットできる", async (context) => {
  const { repo, session, cwd } = await fixture(context);
  writeFileSync(join(repo, "work.txt"), "old work\n");
  git(repo, "add", "work.txt");
  const index = readFileSync(join(repo, ".git", "index"));
  writeFileSync(join(cwd, "work.txt"), "staged\n");
  git(cwd, "add", "work.txt");
  writeFileSync(join(cwd, "work.txt"), "unstaged\n");
  writeFileSync(join(cwd, "untracked.txt"), "untracked\n");

  const preview = await localInfo(session);
  assert(preview.staged && preview.branch && preview.tree);
  assert.deepEqual(preview.stagedFiles, ["work.txt"]);
  const delivered = await commit(
    session,
    preview.head,
    preview.tree,
    "fix: 指摘に対応する",
    preview.branch,
  );
  assert.equal(delivered.treeMatches, true);
  assert.equal(git(cwd, "rev-parse", "HEAD"), delivered.head);
  assert.equal(git(cwd, "rev-parse", "HEAD^"), session.base);
  assert.equal(git(cwd, "show", "HEAD:work.txt"), "staged");
  assert.equal(git(cwd, "log", "-1", "--format=%s"), "fix: 指摘に対応する");
  assert.equal(
    git(cwd, "status", "--porcelain"),
    " M work.txt\n?? untracked.txt",
  );
  assert.equal(readFileSync(join(cwd, "work.txt"), "utf8"), "unstaged\n");
  assert.equal(git(repo, "rev-parse", "HEAD"), session.base);
  assert.deepEqual(readFileSync(join(repo, ".git", "index")), index);
});

test("マージ途中の index を通常のステージ済み変更としてコミットしない", async (context) => {
  const { session, cwd } = await fixture(context);
  const originalBranch = git(cwd, "branch", "--show-current");
  git(cwd, "switch", "-qc", "to-merge");
  writeFileSync(join(cwd, "work.txt"), "merge candidate\n");
  git(cwd, "add", "work.txt");
  git(cwd, "commit", "-qm", "candidate");
  git(cwd, "switch", "-q", originalBranch);
  git(cwd, "merge", "-q", "--no-commit", "--no-ff", "to-merge");
  const mergeHead = git(cwd, "rev-parse", "MERGE_HEAD");
  const preview = await localInfo(session);
  assert(preview.branch && preview.tree);

  await assert.rejects(
    commit(
      session,
      preview.head,
      preview.tree,
      "unintended merge",
      preview.branch,
    ),
    /マージなどの操作が進行中/,
  );
  assert.equal(git(cwd, "rev-parse", "HEAD"), preview.head);
  assert.equal(git(cwd, "rev-parse", "MERGE_HEAD"), mergeHead);
  assert.equal(git(cwd, "show", ":work.txt"), "merge candidate");
});

test("確認後に index が変わった場合はコミットせず両方の変更を保持する", async (context) => {
  const { session, cwd } = await fixture(context);
  writeFileSync(join(cwd, "work.txt"), "confirmed\n");
  git(cwd, "add", "work.txt");
  const preview = await localInfo(session);
  assert(preview.branch && preview.tree);
  writeFileSync(join(cwd, "work.txt"), "new staging\n");
  git(cwd, "add", "work.txt");
  writeFileSync(join(cwd, "work.txt"), "new edit\n");

  await assert.rejects(
    commit(session, preview.head, preview.tree, "stale", preview.branch),
    /ステージ済み変更またはブランチが変わりました/,
  );
  assert.equal(git(cwd, "rev-parse", "HEAD"), preview.head);
  assert.equal(git(cwd, "show", ":work.txt"), "new staging");
  assert.equal(readFileSync(join(cwd, "work.txt"), "utf8"), "new edit\n");
});

test("Git のコミットフックが tree を変更したときは追加の確認が必要と分かる", async (context) => {
  const { repo, session, cwd } = await fixture(context);
  writeFileSync(
    join(repo, ".git/hooks/pre-commit"),
    `#!/bin/sh
printf '%s\n' 'hook edit' > work.txt
git add -- work.txt
`,
    { mode: 0o700 },
  );
  writeFileSync(join(cwd, "work.txt"), "preview\n");
  git(cwd, "add", "work.txt");
  const preview = await localInfo(session);
  assert(preview.branch && preview.tree);

  const delivered = await commit(
    session,
    preview.head,
    preview.tree,
    "with hook",
    preview.branch,
  );

  assert.equal(delivered.head, git(cwd, "rev-parse", "HEAD"));
  assert.equal(delivered.treeMatches, false);
  assert.equal(git(cwd, "show", "HEAD:work.txt"), "hook edit");
  assert.equal(git(cwd, "show", ":work.txt"), "preview");
});

function pushFixture(directory: string, repo: string, beforeReceive = "") {
  const remote = join(directory, "remote.git");
  git(directory, "init", "-q", "--bare", remote);
  const ssh = join(directory, "ssh.sh");
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  writeFileSync(
    ssh,
    `#!/bin/sh
[ "$1" = git@github.com ] || exit 77
case "$2" in
  "git-receive-pack 'write/project.git'")
    cd ${quote(remote)} || exit 77
    ${beforeReceive}
    exec git-receive-pack ${quote(remote)} ;;
  "git-upload-pack 'write/project.git'") exec git-upload-pack ${quote(remote)} ;;
  *) exit 77 ;;
esac
`,
    { mode: 0o700 },
  );
  git(repo, "config", "ssh.variant", "simple");
  git(repo, "config", "core.sshCommand", quote(ssh));
  git(repo, "remote", "add", "origin", "https://github.com/read/project.git");
  git(
    repo,
    "remote",
    "set-url",
    "--push",
    "origin",
    "git@github.com:write/project.git",
  );
  git(repo, "config", "remote.origin.mirror", "true");
  git(repo, "config", "push.followTags", "true");
  return remote;
}

test("確認した GitHub の送信先にセッションの HEAD だけを push する", async (context) => {
  const { directory, repo, session, cwd } = await fixture(context);
  const remote = pushFixture(directory, repo);
  git(cwd, "switch", "-qc", "review/fix");
  git(repo, "tag", "extra-tag");
  writeFileSync(join(cwd, "work.txt"), "not for push\n");
  git(cwd, "add", "work.txt");

  const preview = await localInfo(session);
  assert.deepEqual(preview.repositories, ["read/project", "write/project"]);
  assert.deepEqual(preview.pushRepositories, ["write/project"]);
  await push(session, "write/project", preview.head, "review/fix");

  assert.equal(
    git(remote, "for-each-ref", "--format=%(objectname) %(refname)"),
    `${session.base} refs/heads/review/fix`,
  );
  assert.equal(git(remote, "show", "refs/heads/review/fix:work.txt"), "base");
  assert.equal(git(cwd, "show", ":work.txt"), "not for push");
});

test("同じ HEAD の別ブランチへ切り替えたら確認済みの push を拒否する", async (context) => {
  const { directory, repo, session, cwd } = await fixture(context);
  const remote = pushFixture(directory, repo);
  git(cwd, "switch", "-qc", "review/fix");
  const preview = await localInfo(session);
  git(cwd, "switch", "-qc", "review/other");

  await assert.rejects(
    push(session, "write/project", preview.head, "review/fix"),
    /ブランチ/,
  );
  assert.equal(git(remote, "for-each-ref"), "");
});

test("GitHub のブランチが進んだ後に以前の HEAD を push しても先端が巻き戻らない", async (context) => {
  const { directory, repo, session, cwd } = await fixture(context);
  const remote = pushFixture(directory, repo);
  git(cwd, "switch", "-qc", "review/fix");
  git(cwd, "commit", "--allow-empty", "-qm", "another writer");
  const advanced = git(cwd, "rev-parse", "HEAD");
  git(cwd, "push", "-q", remote, "HEAD:refs/heads/review/fix");
  git(cwd, "reset", "--soft", session.base);

  await assert.rejects(
    push(session, "write/project", session.base, "review/fix"),
    /push/,
  );
  assert.equal(git(remote, "rev-parse", "refs/heads/review/fix"), advanced);
  assert.equal(git(cwd, "rev-parse", "HEAD"), session.base);
});

test("PR の元ブランチに専用 worktree のコミットを早送りで送信する", async (context) => {
  const { directory, repo, session, cwd } = await fixture(context);
  const remote = pushFixture(directory, repo);
  git(cwd, "push", "-q", remote, "HEAD:refs/heads/review/fix");
  git(cwd, "commit", "--allow-empty", "-qm", "review fix");
  const preview = await localInfo(session);
  assert(preview.branch);

  await pushToPull(
    session,
    "write/project",
    preview.head,
    preview.branch,
    "review/fix",
    session.base,
  );

  assert.equal(
    git(remote, "for-each-ref", "--format=%(objectname) %(refname)"),
    `${preview.head} refs/heads/review/fix`,
  );
  assert.equal(git(cwd, "branch", "--show-current"), preview.branch);
});

test("PR の送信先が削除されていたら元ブランチを作り直さない", async (context) => {
  const { directory, repo, session, cwd } = await fixture(context);
  const remote = pushFixture(directory, repo);
  git(cwd, "commit", "--allow-empty", "-qm", "review fix");
  const preview = await localInfo(session);
  assert(preview.branch);

  await assert.rejects(
    pushToPull(
      session,
      "write/project",
      preview.head,
      preview.branch,
      "review/fix",
      session.base,
    ),
    /送信先ブランチが変わりました/,
  );
  assert.equal(git(remote, "for-each-ref"), "");
});

test("PR の先端が履歴に含まれない push は replace refs があっても拒否する", async (context) => {
  const { directory, repo, session, cwd } = await fixture(context);
  const remote = pushFixture(directory, repo);
  const branch = git(cwd, "branch", "--show-current");
  git(cwd, "switch", "-qc", "upstream");
  git(cwd, "commit", "--allow-empty", "-qm", "upstream change");
  const upstream = git(cwd, "rev-parse", "HEAD");
  git(cwd, "push", "-q", remote, "HEAD:refs/heads/review/fix");
  git(cwd, "switch", "-q", branch);
  git(cwd, "commit", "--allow-empty", "-qm", "local change");
  const head = git(cwd, "rev-parse", "HEAD");
  git(cwd, "replace", "--graft", head, upstream);
  git(cwd, "merge-base", "--is-ancestor", upstream, head);

  await assert.rejects(
    pushToPull(session, "write/project", head, branch, "review/fix", upstream),
    /先端を含む履歴をセッションで確認できません/,
  );
  assert.equal(git(remote, "rev-parse", "refs/heads/review/fix"), upstream);
});

test("PR の送信先が確認と送信の間に進んだ場合は早送り可能でも push を拒否する", async (context) => {
  const { directory, repo, session, cwd } = await fixture(context);
  git(cwd, "commit", "--allow-empty", "-qm", "intervening commit");
  const intervening = git(cwd, "rev-parse", "HEAD");
  git(cwd, "commit", "--allow-empty", "-qm", "review fix");
  const preview = await localInfo(session);
  assert(preview.branch);
  const remote = pushFixture(
    directory,
    repo,
    `git update-ref refs/heads/review/fix ${intervening} ${session.base} || exit 77`,
  );
  git(cwd, "push", "-q", remote, `${session.base}:refs/heads/review/fix`);
  git(remote, "fetch", "-q", "--no-write-fetch-head", cwd, intervening);

  await assert.rejects(
    pushToPull(
      session,
      "write/project",
      preview.head,
      preview.branch,
      "review/fix",
      session.base,
    ),
    /送信先ブランチが変わりました/,
  );
  assert.equal(git(remote, "rev-parse", "refs/heads/review/fix"), intervening);
});
