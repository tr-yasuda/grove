import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "vitest";
import { createCherryPickFixture } from "./fixtures/cherryPick.ts";

test("新規作業ツリーの作成フックが残したファイルを保持して停止する", async ({
  onTestFinished,
}) => {
  const fixture = await createCherryPickFixture();
  onTestFinished(fixture.close);
  const { git, gitAt, repo, session, base, service } = fixture;
  const { token } = await fixture.preview();
  const hooks = join(repo, ".git/hooks");
  await mkdir(hooks, { recursive: true });
  git("config", "core.hooksPath", hooks);
  await writeFile(
    join(hooks, "post-checkout"),
    "#!/bin/sh\nprintf 'hook output\\n' > extra.txt\n",
    { mode: 0o755 },
  );
  const result = await service.api.applyCherryPick(session.id, token);
  assert.equal(result.status, "stopped");
  assert.ok("session" in result);
  assert.equal(gitAt(result.session.cwd, "rev-parse", "HEAD"), base);
  assert.equal(
    await readFile(join(result.session.cwd, "extra.txt"), "utf8"),
    "hook output\n",
  );
  assert.equal(git("status", "--porcelain"), "");
});

test("競合したコミットを新規セッションに残し、Git の中止で開始点へ戻れる", async ({
  onTestFinished,
}) => {
  const fixture = await createCherryPickFixture({ conflict: true });
  onTestFinished(fixture.close);
  const { base, incoming, git, gitAt, session, service } = fixture;
  const { token } = await fixture.preview();
  const result = await service.api.applyCherryPick(session.id, token);
  assert.equal(result.status, "conflict");
  assert.ok("session" in result);
  const cwd = result.session.cwd;
  assert.equal(gitAt(cwd, "rev-parse", "HEAD"), base);
  assert.equal(gitAt(cwd, "rev-parse", "CHERRY_PICK_HEAD"), incoming);
  assert.equal(
    gitAt(cwd, "diff", "--name-only", "--diff-filter=U"),
    "rates.txt",
  );
  assert.equal(git("status", "--porcelain"), "");
  assert.equal(gitAt(session.cwd, "status", "--porcelain"), "");
  await assert.rejects(
    service.api.applyCherryPick(session.id, token),
    /比較をやり直して/,
  );
  gitAt(cwd, "cherry-pick", "--abort");
  assert.equal(gitAt(cwd, "status", "--porcelain"), "");
  assert.equal(gitAt(cwd, "rev-parse", "HEAD"), base);
  assert.equal(await readFile(join(cwd, "rates.txt"), "utf8"), "Target\n");
});

test("作成が中断されたセッションの復旧では取り込みを繰り返さない", async ({
  onTestFinished,
}) => {
  const fixture = await createCherryPickFixture();
  onTestFinished(fixture.close);
  const { gitAt, session } = fixture;
  const { token } = await fixture.preview();
  fixture.service.store.db.exec(
    "CREATE TRIGGER fail_import BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'registration failed'); END",
  );
  await assert.rejects(
    fixture.service.api.applyCherryPick(session.id, token),
    /registration failed/,
  );
  const [pending] = fixture.service.api.pendingSessions();
  assert.ok(pending);
  const imported = gitAt(pending.cwd, "rev-parse", "HEAD");
  assert.notEqual(imported, pending.base);
  fixture.service.store.db.exec("DROP TRIGGER fail_import");
  await fixture.restart();

  await assert.rejects(
    fixture.service.api.applyCherryPick(session.id, token),
    /比較をやり直して/,
  );
  const recovered = await fixture.service.api.recoverSession(pending.id);
  assert.equal(recovered.cwd, pending.cwd);
  assert.equal(gitAt(recovered.cwd, "rev-parse", "HEAD"), imported);
  assert.equal(gitAt(recovered.cwd, "rev-parse", "HEAD^"), pending.base);
  assert.deepEqual(fixture.service.api.pendingSessions(), []);
});

test("別セッション、取り消された比較、再読み込み前の承認で新規作成しない", async ({
  onTestFinished,
}) => {
  const fixture = await createCherryPickFixture();
  onTestFinished(fixture.close);
  const { session, service, repo } = fixture;
  const sibling = await service.api.create(repo, "もう一つのセッション");
  const { token } = await fixture.preview();
  await assert.rejects(
    service.api.applyCherryPick(session.id, randomUUID()),
    /比較をやり直して/,
  );
  await assert.rejects(
    service.api.applyCherryPick(sibling.id, token),
    /比較をやり直して/,
  );
  service.api.cancelCherryPick(session.id, token);
  await assert.rejects(
    service.api.applyCherryPick(session.id, token),
    /比較をやり直して/,
  );
  const preview = await fixture.preview();
  service.resetCherryPickPreview();
  await assert.rejects(
    service.api.applyCherryPick(session.id, preview.token),
    /比較をやり直して/,
  );
  assert.equal(service.api.list().length, 2);
  assert.deepEqual(service.api.pendingSessions(), []);
});

test("親のないコミット、親が複数のコミット、比較後に開始点が変わった場合は取り込まない", async ({
  onTestFinished,
}) => {
  const fixture = await createCherryPickFixture();
  onTestFinished(fixture.close);
  const { session, base, parent, git, gitAt, service } = fixture;
  await assert.rejects(fixture.preview(parent), /親が1つ/);
  git("merge", "--no-ff", "-m", "merge incoming", "incoming");
  await assert.rejects(fixture.preview(git("rev-parse", "HEAD")), /親が1つ/);
  const { token } = await fixture.preview();
  gitAt(session.cwd, "commit", "--allow-empty", "-qm", "moved");
  assert.notEqual(gitAt(session.cwd, "rev-parse", "HEAD"), base);
  assert.deepEqual(await service.api.applyCherryPick(session.id, token), {
    status: "base-changed",
  });
  assert.equal(service.api.list().length, 1);
  assert.deepEqual(service.api.pendingSessions(), []);
});

test("設定した署名が失敗したら新規セッションに Git の途中状態を残す", async ({
  onTestFinished,
}) => {
  const fixture = await createCherryPickFixture();
  onTestFinished(fixture.close);
  const { scratch, git, gitAt, session, service, base, incoming } = fixture;
  const signer = join(scratch, "signer");
  await writeFile(signer, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  git("config", "gpg.format", "openpgp");
  git("config", "gpg.program", signer);
  git("config", "commit.gpgSign", "true");
  const { token } = await fixture.preview();
  const outcome = await service.api.applyCherryPick(session.id, token);
  assert.equal(outcome.status, "stopped");
  assert.ok("session" in outcome);
  const cwd = outcome.session.cwd;
  assert.equal(gitAt(cwd, "rev-parse", "HEAD"), base);
  assert.equal(gitAt(cwd, "rev-parse", "CHERRY_PICK_HEAD"), incoming);
  assert.equal(gitAt(cwd, "diff", "--cached", "--name-only"), "rates.txt");
  assert.equal(gitAt(session.cwd, "status", "--porcelain"), "");
});

test("比較前または比較後に置換参照を見つけると新規作業ツリーを作らない", async ({
  onTestFinished,
}) => {
  const fixture = await createCherryPickFixture();
  onTestFinished(fixture.close);
  const { base, parent, session, git, service } = fixture;
  const { token } = await fixture.preview();
  git("replace", base, parent);
  assert.deepEqual(await service.api.applyCherryPick(session.id, token), {
    status: "replacements",
  });
  const blockedToken = randomUUID();
  const replacement = await service.api.previewCherryPick(
    session.id,
    "refs/heads/incoming",
    blockedToken,
  );
  assert.deepEqual(replacement, { status: "replacements" });
  await assert.rejects(
    service.api.applyCherryPick(session.id, blockedToken),
    /比較をやり直して/,
  );
  assert.deepEqual(service.api.pendingSessions(), []);
  assert.equal(service.api.list().length, 1);
  assert.equal(git("replace", "--list"), base);
});

test("Git の履歴走査で親が1つに見えてもマージコミットを取り込めない", async ({
  onTestFinished,
}) => {
  const fixture = await createCherryPickFixture();
  onTestFinished(fixture.close);
  const { base, git, repo, service } = fixture;
  git("merge", "--no-ff", "-qm", "Merge rates", "incoming");
  const merge = git("rev-parse", "HEAD");
  const gitInfo = join(repo, ".git", "info");
  await mkdir(gitInfo, { recursive: true });
  git("config", "advice.graftFileDeprecated", "false");
  await writeFile(join(gitInfo, "grafts"), merge + " " + base + "\n");
  assert.equal(
    git("rev-list", "--max-count=1", "--parents", merge, "--"),
    merge + " " + base,
  );
  await assert.rejects(fixture.preview(merge), /親が1つ/);
  assert.equal(service.api.list().length, 1);
  assert.deepEqual(service.api.pendingSessions(), []);
});

test("比較後に Git が別の親を使うようになったら開始点を保ち、再比較も拒否する", async ({
  onTestFinished,
}) => {
  const fixture = await createCherryPickFixture();
  onTestFinished(fixture.close);
  const { base, incoming, git, gitAt, repo, service, session } = fixture;
  const { token } = await fixture.preview();
  const info = join(repo, ".git", "info");
  await mkdir(info, { recursive: true });
  git("config", "advice.graftFileDeprecated", "false");
  await writeFile(join(info, "grafts"), incoming + " " + base + "\n");
  assert.equal(
    git("rev-list", "--max-count=1", "--parents", incoming, "--"),
    incoming + " " + base,
  );
  const result = await service.api.applyCherryPick(session.id, token);
  assert.equal(result.status, "stopped");
  assert.ok("session" in result);
  assert.equal(gitAt(result.session.cwd, "rev-parse", "HEAD"), base);
  assert.equal(gitAt(result.session.cwd, "status", "--porcelain"), "");
  await assert.rejects(fixture.preview(), /親が1つ/);
});

test("新規作業ツリーの作成中に置換参照が追加されたら、比較した内容の取り込みを停止する", async ({
  onTestFinished,
}) => {
  const fixture = await createCherryPickFixture();
  onTestFinished(fixture.close);
  const { git, gitAt, repo, session, base, incoming, parent, service } =
    fixture;
  const { token } = await fixture.preview();
  const hooks = join(repo, ".git/hooks");
  await mkdir(hooks, { recursive: true });
  git("config", "core.hooksPath", hooks);
  await writeFile(
    join(hooks, "post-checkout"),
    `#!/bin/sh\ngit replace ${incoming} ${parent}\n`,
    { mode: 0o755 },
  );

  const result = await service.api.applyCherryPick(session.id, token);

  assert.equal(git("replace", "--list"), incoming);
  assert.equal(result.status, "stopped");
  assert.ok("session" in result);
  assert.equal(gitAt(result.session.cwd, "rev-parse", "HEAD"), base);
  assert.equal(gitAt(result.session.cwd, "status", "--porcelain"), "");
  assert.equal(
    await readFile(join(result.session.cwd, "rates.txt"), "utf8"),
    "Base\n",
  );
  assert.equal(gitAt(session.cwd, "rev-parse", "HEAD"), base);
});

test("ヘッダーと本文の区切りがないコミットの比較と取り込みを拒否する", async ({
  onTestFinished,
}) => {
  const fixture = await createCherryPickFixture();
  onTestFinished(fixture.close);
  const { git, incoming, repo, service, session } = fixture;
  const commit = git("cat-file", "commit", incoming);
  const [header] = commit.split("\n\n");
  const malformed = execFileSync(
    "git",
    ["hash-object", "--literally", "-t", "commit", "-w", "--stdin"],
    { cwd: repo, encoding: "utf8", input: header + "\n" },
  ).trim();
  assert.equal(
    git("rev-parse", "--verify", malformed + "^{commit}"),
    malformed,
  );
  const { token } = await fixture.preview();

  await assert.rejects(fixture.preview(malformed), /コミットヘッダーが無効/);
  await assert.rejects(
    service.api.applyCherryPick(session.id, token),
    /比較をやり直して/,
  );
  assert.equal(service.api.list().length, 1);
  assert.deepEqual(service.api.pendingSessions(), []);
});
