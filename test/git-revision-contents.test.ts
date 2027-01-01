import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi, type TestContext } from "vitest";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

function fixture(onTestFinished: TestContext["onTestFinished"]) {
  const scratch = mkdtempSync(join(tmpdir(), "grove-git-revision-contents-"));
  const repo = join(scratch, "repo");
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    rmSync(scratch, { recursive: true, force: true });
  });

  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo }).toString().trim();
  git("init", "-qb", "main", "--template=");
  const commit = (message: string) => {
    git("add", "-A");
    git(...testGitIdentity, "commit", "-qm", message);
    return git("rev-parse", "HEAD");
  };
  return { repo, service, git, commit };
}

test("改名前後の固定したコミットから元のバイトを読み取る", async ({
  onTestFinished,
}) => {
  const { repo, service, git, commit } = fixture(onTestFinished);
  const oldPath = "old [JP].bin";
  const path = "new [JP].bin";
  const original = Uint8Array.of(0, 255, ...Buffer.alloc(1024, 65));
  const modified = Uint8Array.of(0, 254, ...Buffer.alloc(1024, 65));
  writeFileSync(join(repo, oldPath), original);
  const before = commit("Before rename");
  git("mv", oldPath, path);
  writeFileSync(join(repo, path), modified);
  const after = commit("After rename");
  const session = await service.api.create(repo, "バイナリの変更を調べる");
  writeFileSync(join(session.cwd, path), "worktree contents");

  const comparison = await service.api.gitRevisionComparison(
    session.id,
    before,
    after,
  );
  assert.deepEqual(comparison.files, [{ status: "R", oldPath, path }]);
  assert.deepEqual(
    await service.api.gitRevisionContents(
      session.id,
      comparison.before,
      comparison.after,
      comparison.files[0].oldPath,
      comparison.files[0].path,
      randomUUID(),
    ),
    {
      before: {
        kind: "file",
        id: git("rev-parse", before + ":" + oldPath),
        bytes: original,
      },
      after: {
        kind: "file",
        id: git("rev-parse", after + ":" + path),
        bytes: modified,
      },
    },
  );
});

test("追加した空ファイルと比較元にファイルがない状態を区別する", async ({
  onTestFinished,
}) => {
  const { repo, service, git, commit } = fixture(onTestFinished);
  const path = "empty.bin";
  writeFileSync(join(repo, path), "");
  const after = commit("Add an empty file");
  const { id } = await service.api.create(repo, "初回コミットを調べる");
  const history = await service.api.gitCommitHistoryChanges(
    id,
    after,
    randomUUID(),
  );
  assert(history.kind === "comparison");
  assert.deepEqual(
    await service.api.gitRevisionContents(
      id,
      history.before,
      history.after,
      null,
      path,
      randomUUID(),
    ),
    {
      before: { kind: "absent" },
      after: {
        kind: "file",
        id: git("rev-parse", after + ":" + path),
        bytes: new Uint8Array(),
      },
    },
  );
});

test("8 MiB ちょうどの本文と上限を1バイト超えた版を区別する", async ({
  onTestFinished,
}) => {
  const { repo, service, git, commit } = fixture(onTestFinished);
  const path = "large.bin";
  const limit = 8 * 1024 * 1024;
  const original = Uint8Array.from(Buffer.alloc(limit, 9));
  writeFileSync(join(repo, path), original);
  const before = commit("At the size limit");
  writeFileSync(join(repo, path), Buffer.alloc(limit + 1, 10));
  const after = commit("Over the size limit");
  const { id } = await service.api.create(repo, "大きなファイルの変更を調べる");

  const result = await service.api.gitRevisionContents(
    id,
    before,
    after,
    path,
    path,
    randomUUID(),
  );
  assert.equal(result.before.kind, "file");
  assert.equal(result.before.id, git("rev-parse", before + ":" + path));
  assert.equal(Buffer.compare(result.before.bytes, original), 0);
  assert.equal(result.after.kind, "large");
  assert.equal(result.after.id, git("rev-parse", after + ":" + path));
  assert.equal(result.after.size, limit + 1);
});

test("履歴の Git オブジェクトが手元にない側を本文がある側と区別する", async ({
  onTestFinished,
}) => {
  const { repo, service, git, commit } = fixture(onTestFinished);
  const path = "asset.bin";
  writeFileSync(join(repo, path), Uint8Array.of(0, 17));
  const before = commit("Write an older asset");
  const missing = git("rev-parse", before + ":" + path);
  const available = Uint8Array.of(0, 18);
  writeFileSync(join(repo, path), available);
  const after = commit("Write the current asset");
  const { id } = await service.api.create(repo, "取得できない版を調べる");
  rmSync(join(repo, ".git", "objects", missing.slice(0, 2), missing.slice(2)));

  assert.deepEqual(
    await service.api.gitRevisionContents(
      id,
      before,
      after,
      path,
      path,
      randomUUID(),
    ),
    {
      before: { kind: "missing", id: missing },
      after: {
        kind: "file",
        id: git("rev-parse", after + ":" + path),
        bytes: available,
      },
    },
  );
});

test("リンクの参照先を読まず、Git に保存されたリンクとサブモジュールの版を返す", async ({
  onTestFinished,
}) => {
  const { repo, service, git, commit } = fixture(onTestFinished);
  const path = "library";
  const target = "different contents.txt";
  writeFileSync(join(repo, target), "Contents that should never be shown");
  const moduleCommit = commit("Establish a submodule revision");
  const linkSource = join(repo, "link-source");
  writeFileSync(linkSource, target);
  const link = git("hash-object", "-w", linkSource);
  rmSync(linkSource);
  git("update-index", "--add", "--cacheinfo", `120000,${link},${path}`);
  git(...testGitIdentity, "commit", "-qm", "Add a symlink");
  const before = git("rev-parse", "HEAD");
  git("update-index", "--cacheinfo", `160000,${moduleCommit},${path}`);
  git(
    ...testGitIdentity,
    "commit",
    "-qm",
    "Replace the symlink with a submodule",
  );
  const after = git("rev-parse", "HEAD");
  const { id } = await service.api.create(
    repo,
    "リンクとサブモジュールを調べる",
  );

  assert.deepEqual(
    await service.api.gitRevisionContents(
      id,
      before,
      after,
      path,
      path,
      randomUUID(),
    ),
    {
      before: {
        kind: "symlink",
        id: link,
        bytes: new TextEncoder().encode(target),
      },
      after: { kind: "submodule", id: moduleCommit },
    },
  );
});

test("要求を取り消すと同じセッションで別の要求から読み直せる", async ({
  onTestFinished,
}) => {
  const { repo, service, commit } = fixture(onTestFinished);
  const path = "asset.bin";
  writeFileSync(join(repo, path), Uint8Array.of(0, 17));
  const after = commit("Add an asset");
  const { id } = await service.api.create(repo, "比較の読み込みを取り消す");
  const request = randomUUID();
  const read = service.api.gitRevisionContents(
    id,
    after,
    after,
    null,
    path,
    request,
  );
  const cancelled = assert.rejects(read, { name: "AbortError" });
  service.api.gitCommitHistoryCancel(id, request);
  await cancelled;

  const next = await service.api.gitRevisionContents(
    id,
    after,
    after,
    null,
    path,
    randomUUID(),
  );
  assert(next.after.kind === "file");
  assert.deepEqual(next.after.bytes, Uint8Array.of(0, 17));
});

test("版にないパスとディレクトリを空の本文に置き換えない", async ({
  onTestFinished,
}) => {
  const { repo, service, commit } = fixture(onTestFinished);
  mkdirSync(join(repo, "folder"));
  writeFileSync(join(repo, "folder", "empty"), "");
  const revision = commit("Empty file in a folder");
  const { id } = await service.api.create(repo, "同名のディレクトリを確認する");
  for (const path of ["missing", "folder"]) {
    await assert.rejects(
      service.api.gitRevisionContents(
        id,
        revision,
        revision,
        path,
        "folder/empty",
        randomUUID(),
      ),
      /ファイルがありません|ファイルではありません/u,
    );
  }
});
