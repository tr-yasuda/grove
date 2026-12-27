import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { test, type TestContext } from "vitest";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { sessionLink } from "../src/modules/github/links.ts";
import { Service } from "../src/service.ts";
import { SessionRegistration } from "../src/modules/provisioning/registration.ts";
import { Store } from "../src/store.ts";

function fixture(context: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "grove journal "));
  const previous = process.env.ADE_WORKTREES;
  process.env.ADE_WORKTREES = join(directory, "checkouts");
  context.onTestFinished(() => {
    if (previous === undefined) delete process.env.ADE_WORKTREES;
    else process.env.ADE_WORKTREES = previous;
    rmSync(directory, { recursive: true, force: true });
  });
  const repo = join(directory, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q");
  git(...testGitIdentity, "commit", "--allow-empty", "-qm", "root");
  const database = join(directory, "sessions.sqlite");
  return { directory, repo, database, git };
}

test.for([false, true])(
  "PR セッションが元の作業と PR の紐付けを保つ（登録中断 %s）",
  async (interrupted, context) => {
    const { directory, repo, database, git } = fixture(context);
    let store = new Store(database);
    context.onTestFinished(() => store.db.close());
    let registration = new SessionRegistration(store);
    const upstream = join(directory, "upstream");
    git("clone", "-q", "--bare", repo, upstream);
    const upstreamGit = (...args: string[]) =>
      execFileSync("git", args, { cwd: upstream, encoding: "utf8" }).trim();
    const base = git("rev-parse", "HEAD");
    const head = upstreamGit(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "-c",
      "commit.gpgSign=false",
      "commit-tree",
      `${base}^{tree}`,
      "-p",
      base,
      "-m",
      "PR head",
    );
    upstreamGit("update-ref", "refs/pull/17/head", head);
    upstreamGit("update-ref", "refs/tags/keep-remote", head);
    const ssh = join(directory, "ssh.sh");
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    writeFileSync(
      ssh,
      `#!/bin/sh
[ "$1" = git@github.com ] && [ "$2" = "git-upload-pack 'acme/project.git'" ] || exit 77
exec git-upload-pack ${quote(upstream)}
`,
      { mode: 0o700 },
    );
    git("config", "ssh.variant", "simple");
    git("config", "core.sshCommand", quote(ssh));
    git("remote", "add", "origin", "git@github.com:acme/project.git");
    git("update-ref", "refs/remotes/origin/main", base);
    const gitDir = git("rev-parse", "--absolute-git-dir");
    writeFileSync(join(gitDir, "FETCH_HEAD"), "previous fetch\n");
    const file = join(repo, "work.txt");
    writeFileSync(file, "staged");
    git("add", "work.txt");
    writeFileSync(file, "unstaged");
    const before = git("for-each-ref", "--format=%(objectname) %(refname)");
    const index = readFileSync(join(gitDir, "index"));

    const create = () =>
      registration.create(repo, "PR 17", "claude", {
        repo: "acme/project",
        number: 17,
        head,
      });
    async function recover() {
      store.db.exec(
        "CREATE TEMP TRIGGER fail BEFORE DELETE ON pending_sessions BEGIN SELECT RAISE(ABORT,'storage fault'); END",
      );
      await assert.rejects(create(), /storage fault/);
      store.db.close();
      store = new Store(database);
      registration = new SessionRegistration(store);
      const [pending] = registration.pending();
      return registration.recover(pending.id);
    }
    const session = await (interrupted ? recover() : create());

    assert.deepEqual(sessionLink(store.db, session.id), {
      repo: "acme/project",
      number: 17,
      ci: "—",
      unresolved: null,
    });
    assert.equal(store.get(session.id).base, head);
    assert.equal(store.get(session.id).provider, "claude");
    assert.deepEqual(registration.pending(), []);
    const checkout = (...args: string[]) =>
      execFileSync("git", args, { cwd: session.cwd, encoding: "utf8" }).trim();
    assert.equal(checkout("rev-parse", "HEAD"), head);
    const branch = checkout("symbolic-ref", "HEAD");
    assert.equal(
      git("for-each-ref", "--format=%(objectname) %(refname)")
        .split("\n")
        .filter((entry) => entry !== `${head} ${branch}`)
        .join("\n"),
      before,
    );
    assert.equal(git("rev-parse", "HEAD"), base);
    assert.deepEqual(readFileSync(join(gitDir, "index")), index);
    assert.equal(
      readFileSync(join(gitDir, "FETCH_HEAD"), "utf8"),
      "previous fetch\n",
    );
    assert.equal(readFileSync(file, "utf8"), "unstaged");

    git("replace", head, base);
    await assert.rejects(
      registration.create(repo, "replaced PR", "claude", {
        repo: "acme/project",
        number: 17,
        head,
      }),
      /refs\/replace/,
    );
    assert.equal(git("rev-parse", `refs/replace/${head}`), base);
    assert.deepEqual(registration.pending(), []);
    upstreamGit("update-ref", "refs/pull/17/head", base);
    const registeredRefs = git(
      "for-each-ref",
      "--format=%(objectname) %(refname)",
    );
    await assert.rejects(
      registration.create(repo, "stale PR 17", "claude", {
        repo: "acme/project",
        number: 17,
        head,
      }),
      /PR の版が変わりました/,
    );
    assert.equal(
      git("for-each-ref", "--format=%(objectname) %(refname)"),
      registeredRefs,
    );
    assert.deepEqual(registration.pending(), []);
    assert.equal(store.list().length, 1);
  },
);

test("セッション登録中にプロセスが終了しても、再起動後に登録情報と利用者の作業ディレクトリが残る", async (context) => {
  const { repo, database, git } = fixture(context);
  const exitDuringRegistration = 73;
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
 import {Service} from "./src/service.ts";
 const service = new Service(process.argv[1],()=>{});
 const add=service.store.add.bind(service.store);
 service.store.add=(session)=>{add(session);process.exit(${exitDuringRegistration});};
 await service.api.create(process.argv[2],"recover me","claude");
 `,
      database,
      repo,
    ],
    { encoding: "utf8", timeout: 15000 },
  );
  assert.equal(child.status, exitDuringRegistration, child.stderr);
  const service = new Service(database, () => {});
  context.onTestFinished(() => service.store.db.close());
  assert.equal(service.api.list().length, 0);
  const [pending] = service.api.pendingSessions();
  assert.equal(pending.name, "recover me");
  const marker = join(pending.cwd, "uncommitted");
  writeFileSync(marker, "do not discard");
  const worktrees = git("worktree", "list", "--porcelain");
  const recovery = service.api.recoverSession(pending.id);
  await assert.rejects(service.api.recoverSession(pending.id), /作成中/);
  assert.throws(() => service.api.forgetPendingSession(pending.id), /作成中/);
  const recovered = await recovery;
  assert.equal(recovered.cwd, pending.cwd);
  assert.equal(recovered.provider, "claude");
  assert.equal(recovered.base, git("rev-parse", "HEAD"));
  assert.equal(service.api.pendingSessions().length, 0);
  assert.equal(service.api.list().length, 1);
  assert.equal(readFileSync(marker, "utf8"), "do not discard");
  assert.equal(git("worktree", "list", "--porcelain"), worktrees);
  await assert.rejects(service.api.recoverSession(pending.id), /復旧対象/);
});

test("差し替えられた作業ディレクトリの登録を拒否し、登録情報を破棄してもディレクトリは削除しない", async (context) => {
  const { repo, database, git } = fixture(context);
  const service = new Service(database, () => {});
  context.onTestFinished(() => service.store.db.close());
  service.store.db.exec(
    "CREATE TEMP TRIGGER fail BEFORE DELETE ON pending_sessions BEGIN SELECT RAISE(ABORT,'storage fault'); END",
  );
  await assert.rejects(service.api.create(repo, "test"), /storage fault/);
  assert.deepEqual(service.api.list(), []);
  service.store.db.exec("DROP TRIGGER fail");
  const [pending] = service.api.pendingSessions();
  git("worktree", "remove", pending.cwd);
  git("worktree", "add", "--detach", pending.cwd, "HEAD");
  const marker = join(pending.cwd, "mine");
  writeFileSync(marker, "own files");
  await assert.rejects(service.api.recoverSession(pending.id), /所有情報/);
  assert.equal(service.api.pendingSessions().length, 1);
  service.api.forgetPendingSession(pending.id);
  assert.equal(readFileSync(marker, "utf8"), "own files");
  assert.deepEqual(service.api.pendingSessions(), []);
  assert.throws(
    () => service.api.forgetPendingSession(pending.id),
    /復旧対象が見つかりません/,
  );
  assert.equal(readFileSync(marker, "utf8"), "own files");
});

test("空欄でセッションを登録してもリポジトリ名から識別できる名前を表示する", async (context) => {
  const { repo, database } = fixture(context);
  const service = new Service(database, () => {});
  context.onTestFinished(() => service.store.db.close());
  const created = await service.api.create(repo, "  \t ");
  assert.match(created.name, /^repo \/ [a-f0-9]{6}$/);
  assert.equal(service.api.list()[0].name, created.name);
});

test("スキーマをv2に移行するときに既存セッションを保持して登録履歴を追加する", async (context) => {
  const { repo, database } = fixture(context);
  const initial = new Service(database, () => {});
  const created = await initial.create(repo, "existing");
  initial.store.db.exec(
    "ALTER TABLE sessions DROP COLUMN provider; DROP TABLE pending_sessions; PRAGMA user_version=2",
  );
  initial.store.db.close();
  const restarted = new Service(database, () => {});
  context.onTestFinished(() => restarted.store.db.close());
  assert.equal(restarted.api.list()[0].id, created.id);
  assert.equal(restarted.api.list()[0].provider, "codex");
  assert.deepEqual(restarted.api.pendingSessions(), []);
});

test("基準リビジョンが存在しない場合やコミット以外の場合も復旧用に作業ディレクトリを残す", async (context) => {
  const { repo, database, git } = fixture(context);
  const service = new Service(database, () => {});
  context.onTestFinished(() => service.store.db.close());
  service.store.db.exec(
    "CREATE TEMP TRIGGER fail BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT,'abort registration'); END",
  );
  await assert.rejects(service.api.create(repo, "keep"), /abort registration/);
  service.store.db.exec("DROP TRIGGER fail");
  const [pending] = service.api.pendingSessions();
  const update = service.store.db.prepare(
    "UPDATE pending_sessions SET base=? WHERE id=?",
  );
  for (const badBase of [
    "0".repeat(pending.base.length),
    git("rev-parse", "HEAD^{tree}"),
  ]) {
    update.run(badBase, pending.id);
    await assert.rejects(
      service.api.recoverSession(pending.id),
      /基準コミット/,
    );
    assert.equal(service.api.list().length, 0);
    assert.equal(service.api.pendingSessions().length, 1);
  }
  update.run(pending.base, pending.id);
  await service.api.recoverSession(pending.id);
  assert.equal(service.api.list().length, 1);
});

test("作成途中の登録には同じIDの旧形式の作業ツリーを流用できない", async (context) => {
  const { repo, database, git } = fixture(context);
  const service = new Service(database, () => {});
  context.onTestFinished(() => service.store.db.close());
  const id = "abcd1234-0000-4000-8000-000000000000";
  const legacy = join(repo, "..", "abcd1234-legacy");
  git("worktree", "add", "--detach", legacy, "HEAD");
  service.store.db
    .prepare(
      "INSERT INTO pending_sessions(id,repo,cwd,name,base) VALUES(?,?,?,?,?)",
    )
    .run(id, repo, legacy, "旧形式", git("rev-parse", "HEAD"));
  await assert.rejects(service.api.recoverSession(id), /所有情報/);
  assert.equal(service.api.pendingSessions().length, 1);
  assert.deepEqual(service.api.list(), []);
});
