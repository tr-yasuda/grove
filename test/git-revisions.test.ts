import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi, type TestContext } from "vitest";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

function fixture(
  onTestFinished: TestContext["onTestFinished"],
  objectFormat = "sha1",
) {
  const scratch = mkdtempSync(join(tmpdir(), "grove-git-revisions-"));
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
  git("init", "-qb", "main", "--template=", `--object-format=${objectFormat}`);
  return { scratch, repo, service, git };
}

test("セッションのローカルコミットを指定して保存時の本文を比較する", async ({
  onTestFinished,
}) => {
  const { repo, service, git } = fixture(onTestFinished);
  writeFileSync(join(repo, "rates.txt"), "Base rate\n");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Base rates");
  const before = git("rev-parse", "HEAD");
  writeFileSync(join(repo, "rates.txt"), "Reduced rate\n");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Reduced rates");
  const after = git("rev-parse", "HEAD");
  const session = await service.api.create(repo, "料金の比較");
  writeFileSync(join(session.cwd, "rates.txt"), "Uncommitted rate\n");

  const comparison = await service.api.gitRevisionComparison(
    session.id,
    before,
    after,
  );
  assert.deepEqual(comparison, {
    before,
    after,
    files: [{ path: "rates.txt", oldPath: "rates.txt", status: "M" }],
  });
  const { path, oldPath } = comparison.files[0];
  assert.deepEqual(
    await service.api.gitRevisionFile(session.id, before, after, oldPath, path),
    { before: "Base rate\n", after: "Reduced rate\n" },
  );
});

test("タグとブランチをコミットに固定し、参照が進んでも改名前後の本文を開ける", async ({
  onTestFinished,
}) => {
  const { repo, service, git } = fixture(onTestFinished, "sha256");
  const oldPath = "old/path [JP].txt";
  const path = "new/path [JP].txt";
  mkdirSync(join(repo, "old"));
  mkdirSync(join(repo, "new"));
  const kept = "Retained rate\n".repeat(12);
  writeFileSync(join(repo, oldPath), "Old rate\n" + kept);
  writeFileSync(join(repo, "obsolete.txt"), "Obsolete rate\n");
  git("add", "-A");
  git(...testGitIdentity, "commit", "-qm", "Starting rates");
  const before = git("rev-parse", "HEAD");
  git(...testGitIdentity, "tag", "-a", "release", "-m", "Past release");
  git("mv", oldPath, path);
  writeFileSync(join(repo, path), "New rate\n" + kept);
  writeFileSync(join(repo, "added.txt"), "Added rate\n");
  rmSync(join(repo, "obsolete.txt"));
  git("add", "-A");
  git(...testGitIdentity, "commit", "-qm", "Renamed rates");
  const after = git("rev-parse", "HEAD");
  git("branch", "release");
  git("branch", before.slice(0, 12));
  git("update-ref", "refs/remotes/origin/release", after);
  const { id } = await service.api.create(repo, "過去のコミットを調べる");
  const points = service.store.points(id);

  const comparison = await service.api.gitRevisionComparison(
    id,
    "refs/tags/release",
    "refs/heads/release",
  );
  assert.deepEqual(comparison, {
    before,
    after,
    files: [
      { path: "added.txt", oldPath: "added.txt", status: "A" },
      { path, oldPath, status: "R" },
      { path: "obsolete.txt", oldPath: "obsolete.txt", status: "D" },
    ],
  });
  assert.deepEqual(
    await service.api.gitRevisionComparison(
      id,
      before.slice(0, 12),
      "refs/remotes/origin/release",
    ),
    comparison,
  );
  const refs = await service.api.gitRevisionRefs(id);
  assert(refs.includes("refs/heads/release"));
  assert(refs.includes("refs/tags/release"));
  assert(refs.includes("refs/remotes/origin/release"));

  git("update-ref", "refs/heads/release", before);
  assert.deepEqual(
    await service.api.gitRevisionFile(
      id,
      comparison.before,
      comparison.after,
      oldPath,
      path,
    ),
    { before: "Old rate\n" + kept, after: "New rate\n" + kept },
  );
  assert.deepEqual(
    await service.api.gitRevisionFile(id, before, after, null, "added.txt"),
    { before: "", after: "Added rate\n" },
  );
  assert.deepEqual(
    await service.api.gitRevisionFile(id, before, after, "obsolete.txt", null),
    { before: "Obsolete rate\n", after: "" },
  );
  assert.deepEqual(
    await service.api.gitRevisionComparison(
      id,
      "refs/tags/release",
      "refs/heads/release",
    ),
    { before, after: before, files: [] },
  );
  assert.deepEqual(service.store.points(id), points);
});

test("部分クローンで改名前の本文が欠けても他の変更を開ける", async ({
  onTestFinished,
}) => {
  const { scratch, repo, service, git } = fixture(onTestFinished);
  git("config", "uploadpack.allowFilter", "true");
  git("config", "uploadpack.allowAnySHA1InWant", "true");
  writeFileSync(join(repo, "rates.txt"), "Historical rate\n");
  const retained = "Retained detail\n".repeat(12);
  writeFileSync(join(repo, "old-name.txt"), "Old heading\n" + retained);
  git("add", "-A");
  git(...testGitIdentity, "commit", "-qm", "Historical rates");
  const before = git("rev-parse", "HEAD");
  const missingBlob = git("rev-parse", "HEAD:rates.txt");
  const missingRenameBlob = git("rev-parse", "HEAD:old-name.txt");
  writeFileSync(join(repo, "rates.txt"), "Present rate\n");
  writeFileSync(join(repo, "extra.txt"), "Present adjustment\n");
  rmSync(join(repo, "old-name.txt"));
  writeFileSync(join(repo, "new-name.txt"), "New heading\n" + retained);
  git("add", "-A");
  git(...testGitIdentity, "commit", "-qm", "Present rates");
  const after = git("rev-parse", "HEAD");

  const partialRepo = join(scratch, "partial");
  git(
    "-c",
    "protocol.file.allow=always",
    "clone",
    "-q",
    "--filter=blob:none",
    `file://${repo}`,
    partialRepo,
  );
  const { id } = await service.api.create(partialRepo, "不足した版を調べる");
  const missingObjects = () =>
    execFileSync("git", ["rev-list", "--objects", "--missing=print", "HEAD"], {
      cwd: partialRepo,
      encoding: "utf8",
    }).split("\n");
  assert(missingObjects().includes("?" + missingBlob));
  assert(missingObjects().includes("?" + missingRenameBlob));

  const comparison = await service.api.gitRevisionComparison(id, before, after);
  assert.equal(comparison.renameDetectionUnavailable, true);
  assert.deepEqual(comparison.files, [
    { path: "extra.txt", oldPath: "extra.txt", status: "A" },
    { path: "new-name.txt", oldPath: "new-name.txt", status: "A" },
    { path: "old-name.txt", oldPath: "old-name.txt", status: "D" },
    { path: "rates.txt", oldPath: "rates.txt", status: "M" },
  ]);
  await assert.rejects(
    service.api.gitRevisionFile(id, before, after, "rates.txt", "rates.txt"),
  );
  assert.deepEqual(
    await service.api.gitRevisionFile(id, before, after, null, "extra.txt"),
    { before: "", after: "Present adjustment\n" },
  );
  assert(missingObjects().includes("?" + missingBlob));
  assert(missingObjects().includes("?" + missingRenameBlob));
});

test("除外設定があってもサブモジュール ID の変化を表示し、欠落パスを空と扱わない", async ({
  onTestFinished,
}) => {
  const { repo, service, git } = fixture(onTestFinished);
  writeFileSync(join(repo, "empty.txt"), "");
  git("add", "-A");
  git(...testGitIdentity, "commit", "-qm", "Empty file");
  const firstComponent = git("rev-parse", "HEAD");
  const path = "components/library";
  git(
    "update-index",
    "--add",
    "--cacheinfo",
    `160000,${firstComponent},${path}`,
  );
  git(...testGitIdentity, "commit", "-qm", "Pinned library");
  const before = git("rev-parse", "HEAD");
  git("update-index", "--cacheinfo", `160000,${before},${path}`);
  git(...testGitIdentity, "commit", "-qm", "Updated library");
  const after = git("rev-parse", "HEAD");
  git("config", "diff.ignoreSubmodules", "all");
  const { id } = await service.api.create(repo, "ライブラリ版の比較");

  assert.deepEqual(await service.api.gitRevisionComparison(id, before, after), {
    before,
    after,
    files: [{ path, oldPath: path, status: "M" }],
  });
  assert.deepEqual(
    await service.api.gitRevisionFile(id, before, after, path, path),
    {
      before: `Subproject commit ${firstComponent}\n`,
      after: `Subproject commit ${before}\n`,
    },
  );
  assert.deepEqual(
    await service.api.gitRevisionFile(
      id,
      before,
      after,
      "empty.txt",
      "empty.txt",
    ),
    {
      before: "",
      after: "",
    },
  );
  await assert.rejects(
    service.api.gitRevisionFile(id, before, after, "missing.txt", "empty.txt"),
    /指定したコミットにファイルがありません/,
  );
});
