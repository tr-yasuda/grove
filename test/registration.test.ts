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
import { Service } from "../src/service.ts";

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
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "--allow-empty",
    "-qm",
    "root",
  );
  const database = join(directory, "sessions.sqlite");
  return { repo, database, git };
}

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
