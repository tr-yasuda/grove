import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi, type TestContext } from "vitest";
import { Service } from "../src/service.ts";

function fixture(context: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "grove-fork-"));
  const repo = join(directory, "project");
  mkdirSync(repo);
  vi.stubEnv("ADE_WORKTREES", join(directory, "trees"));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git(repo, "init", "-q");
  writeFileSync(join(repo, "base.txt"), "base");
  git(repo, "add", ".");
  git(repo, ...testGitIdentity, "commit", "-qm", "root");
  const database = join(directory, "sessions.sqlite");
  let service = new Service(database, () => {});
  context.onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    repo,
    git,
    service,
    restart() {
      service.store.db.close();
      service = new Service(database, () => {});
      return service;
    },
  };
}
test(
  "選んだ版を独立ブランチに固定し、元の変更、会話、承認、下書き、後続の履歴を引き継がない",
  { timeout: 20000 },
  async (context) => {
    const { service, git, repo, restart } = fixture(context);
    const parent = await service.api.create(repo, "親", "claude");
    service.store.setThread(parent.id, "private-thread");
    service.store.log(parent.id, "user", "first request");
    service.store.log(parent.id, "approval", "confirm");
    writeFileSync(join(parent.cwd, "feature.txt"), "checkpoint");
    const { rev } = await service.api.inspect(parent.id);
    service.store.note(parent.id, {
      base: parent.base,
      target: rev,
      path: "feature.txt",
      oldPath: "feature.txt",
      start: 1,
      end: 1,
      code: "checkpoint",
      text: "draft",
      side: "new",
    });
    writeFileSync(join(parent.cwd, "feature.txt"), "later");
    git(parent.cwd, "add", "feature.txt");
    writeFileSync(join(parent.cwd, "feature.txt"), "latest");
    writeFileSync(join(repo, "base.txt"), "do not touch");
    await service.api.inspect(parent.id);
    const parentStatus = git(parent.cwd, "status", "--porcelain");
    const child = await service.api.forkSession(parent.id, rev, "子");
    assert.notEqual(child.cwd, parent.cwd);
    assert.equal(git(child.cwd, "rev-parse", "HEAD^{tree}"), rev);
    assert.equal(git(child.cwd, "rev-parse", "HEAD^"), parent.base);
    assert.equal(git(child.cwd, "status", "--porcelain"), "");
    assert.equal(
      readFileSync(join(child.cwd, "feature.txt"), "utf8"),
      "checkpoint",
    );
    assert.equal(readFileSync(join(repo, "base.txt"), "utf8"), "do not touch");
    assert.equal(
      readFileSync(join(parent.cwd, "feature.txt"), "utf8"),
      "latest",
    );
    assert.equal(git(parent.cwd, "status", "--porcelain"), parentStatus);
    assert.equal(git(parent.cwd, "show", ":feature.txt"), "later");
    service.store.log(parent.id, "assistant", "after");
    const reopened = restart();
    const detail = reopened.api.detail(child.id);
    assert.equal(reopened.store.get(child.id).thread, null);
    assert.equal(reopened.store.get(child.id).provider, "claude");
    assert.equal(reopened.store.get(parent.id).thread, "private-thread");
    assert.equal(reopened.api.detail(parent.id).notes.length, 1);
    assert.deepEqual(detail.asks, []);
    assert.deepEqual(detail.notes, []);
    assert.deepEqual(detail.events, []);
    assert.equal(detail.origin?.source, parent.id);
    assert.equal(detail.origin?.tree, rev);
    const text = (cursor?: number) =>
      reopened.api.forkHistory(child.id, cursor).map((entry) => entry.text);
    assert.deepEqual(text(), ["first request", "confirm"]);
    const [first] = reopened.api.detail(parent.id).events;
    assert.deepEqual(text(first.seq), ["first request"]);
    assert.deepEqual(
      reopened.api
        .forkHistory(child.id, Number.MAX_SAFE_INTEGER)
        .map((entry) => entry.text),
      ["first request", "confirm"],
    );
    assert.throws(() => reopened.api.forkHistory(parent.id));
  },
);
test(
  "別セッションのツリーとコミットを拒否し、登録失敗後の復旧でも分岐元を保持する",
  { timeout: 20000 },
  async (context) => {
    const { service, repo, restart } = fixture(context);
    const parent = await service.api.create(repo, "親");
    const another = await service.api.create(repo, "別");
    writeFileSync(join(parent.cwd, "file"), "parent");
    const { rev } = await service.api.inspect(parent.id);
    await assert.rejects(
      service.api.forkSession(another.id, rev, "invalid"),
      /チェックポイント/,
    );
    service.store.point(parent.id, parent.base, "Snapshot");
    await assert.rejects(
      service.api.forkSession(parent.id, parent.base, "bad"),
      /ツリー/,
    );
    assert.deepEqual(service.api.pendingSessions(), []);
    service.store.db.exec(
      "CREATE TEMP TRIGGER prevent_registration BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT,'busy'); END",
    );
    await assert.rejects(
      service.api.forkSession(parent.id, rev, "待機"),
      /busy/,
    );
    const reopened = restart();
    const [pending] = reopened.api.pendingSessions();
    const child = await reopened.api.recoverSession(pending.id);
    assert.equal(reopened.api.detail(child.id).origin?.source, parent.id);
    assert.equal(readFileSync(join(child.cwd, "file"), "utf8"), "parent");
  },
);

test(
  "旧形式の登録済みセッションでも分岐・部分操作・競合比較を利用できる",
  { timeout: 20000 },
  async (context) => {
    const { repo, git, service } = fixture(context);
    const id = "abcd1234-0000-4000-8000-000000000000";
    const cwd = join(repo, "..", "abcd1234-legacy");
    git(repo, "worktree", "add", "--detach", cwd, "HEAD");
    service.store.add({
      id,
      repo,
      cwd,
      base: git(repo, "rev-parse", "HEAD"),
      name: "旧形式",
      state: "ready",
      archived: 0,
    });
    writeFileSync(join(cwd, "base.txt"), "legacy");
    const { rev } = await service.api.inspect(id);
    await assert.rejects(service.api.worktreeUsage(id), /所有情報/);
    const child = await service.api.forkSession(id, rev, "分岐");
    assert.equal(readFileSync(join(child.cwd, "base.txt"), "utf8"), "legacy");
    const preview = await service.api.partialPreview(id, "base.txt", rev);
    assert.equal(preview.hunks.length, 1);
    await service.api.partialApply(
      id,
      "base.txt",
      rev,
      preview.token,
      0,
      "stage",
    );
    assert.equal(git(cwd, "show", ":base.txt"), "legacy");
    assert.equal(
      (await service.api.compareWorktrees(id, child.id)).merge.status,
      "clean",
    );
    // A non-GitHub origin stops before invoking gh or contacting a remote.
    git(repo, "config", "remote.origin.url", repo);
    const local = await service.api.githubLocal(id);
    assert("repositories" in local);
    assert.deepEqual(local.repositories, []);
  },
);
