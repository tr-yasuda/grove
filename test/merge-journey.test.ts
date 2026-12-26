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
import { test, vi } from "vitest";
import { Service } from "../src/service.ts";

test(
  "競合の全ステージを再起動後も保持し、元の作業を残して解消結果を統合し、各版と比較できる",
  { timeout: 30000 },
  async (context) => {
    const root = mkdtempSync(join(tmpdir(), "grove-merge-"));
    const repo = join(root, "repo");
    const db = join(root, "app.sqlite");
    const open = () => new Service(db, () => {});
    let app = open();
    context.onTestFinished(() => {
      app.store.db.close();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    });
    vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
    mkdirSync(repo);
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, { cwd, encoding: "utf8" });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.name", "Test");
    git(repo, "config", "user.email", "test@example.org");
    git(repo, "config", "commit.gpgSign", "false");
    git(repo, "config", "core.autocrlf", "false");
    git(repo, "config", "rerere.enabled", "false");
    const path = "theme.txt";
    const commit = (cwd: string, value: string) => {
      writeFileSync(join(cwd, path), value);
      git(cwd, "add", path);
      git(cwd, "commit", "-qm", "set theme");
    };
    const base = "default\n",
      theirs = "light\n",
      ours = "dark\n",
      resolved = "light + dark\n";
    commit(repo, base);
    const initialHead = git(repo, "rev-parse", "HEAD");
    const integration = join(root, "integration");
    git(repo, "switch", "-qc", "personal");
    git(repo, "worktree", "add", "-q", integration, "main");
    writeFileSync(join(repo, path), "staged\n");
    git(repo, "add", path);
    writeFileSync(join(repo, path), "editing\n");
    writeFileSync(join(repo, "draft"), "untracked\n");
    const index = join(repo, ".git", "index");
    const initialIndex = readFileSync(index);
    function checkOriginal() {
      assert.equal(git(repo, "branch", "--show-current").trim(), "personal");
      assert.equal(git(repo, "rev-parse", "HEAD"), initialHead);
      assert.deepEqual(readFileSync(index), initialIndex);
      assert.equal(readFileSync(join(repo, path), "utf8"), "editing\n");
      assert.equal(readFileSync(join(repo, "draft"), "utf8"), "untracked\n");
    }
    const a = await app.api.create(repo, "A");
    const b = await app.api.create(repo, "B");
    commit(a.cwd, theirs);
    commit(b.cwd, ours);
    const incoming = await app.api.inspect(a.id);
    const before = await app.api.inspect(b.id);
    const historyA = app.api.detail(a.id);
    git(integration, "merge", "--ff-only", incoming.head);
    const inB = (...args: string[]) => git(b.cwd, ...args);
    assert.throws(() => inB("merge", "main"), { status: 1 });
    const unmerged = () => inB("ls-files", "--unmerged", "-z");
    const stages = unmerged();
    assert.ok(stages.length);
    for (const [stage, value] of [
      [1, base],
      [2, ours],
      [3, theirs],
    ] as const)
      assert.equal(inB("show", `:${stage}:${path}`), value);
    const file = () => readFileSync(join(b.cwd, path), "utf8");
    const markers = file();
    assert.match(markers, /^<<<<<<< /m);
    assert.ok(markers.includes(ours) && markers.includes(theirs));
    const checkConflict = () => {
      checkOriginal();
      assert.equal(unmerged(), stages);
      assert.equal(file(), markers);
      assert.equal(inB("rev-parse", "MERGE_HEAD").trim(), incoming.head);
      assert.equal(inB("rev-parse", "HEAD").trim(), before.head);
    };
    const conflict = await app.api.inspect(b.id);
    checkConflict();
    app.store.db.close();
    app = open();
    checkConflict();
    const points = app.api.detail(b.id).points.map((point) => point.rev);
    assert.ok(points.includes(before.rev) && points.includes(conflict.rev));
    assert.equal((await app.api.inspect(b.id)).rev, conflict.rev);
    checkConflict();

    await app.api.write(b.id, path, markers, resolved);
    assert.equal(unmerged(), stages);
    const preview = await app.api.conflictFile(b.id, path);
    assert.deepEqual(
      preview.stages.map((stage) => stage.text),
      [base, ours, theirs],
    );
    assert.equal(preview.working.text, resolved);
    assert.ok(preview.token);
    await app.api.stageConflict(b.id, path, preview.token);
    assert.equal(unmerged(), "");
    inB("commit", "-qm", "resolve theme");
    assert.equal(
      inB("show", "-s", "--format=%P").trim(),
      before.head + " " + incoming.head,
    );
    const after = await app.api.inspect(b.id);
    for (const [rev, text] of [
      [before.rev, ours],
      [conflict.rev, markers],
      [incoming.head, theirs],
    ] as const) {
      assert.deepEqual(await app.api.changes(b.id, rev, after.rev), [
        { path, oldPath: path, status: "M" },
      ]);
      assert.deepEqual(await app.api.diff(b.id, rev, after.rev, path, path), {
        before: text,
        after: resolved,
      });
    }
    assert.equal(file(), resolved);
    assert.deepEqual(app.api.detail(a.id), historyA);
    for (const cwd of [integration, a.cwd]) {
      assert.equal(git(cwd, "rev-parse", "HEAD").trim(), incoming.head);
      assert.equal(git(cwd, "status", "--porcelain"), "");
      assert.equal(readFileSync(join(cwd, path), "utf8"), theirs);
    }
    git(integration, "merge", "--ff-only", after.head);
    app.api.archive(a.id, true);
    app.api.archive(b.id, true);
    app.store.db.close();
    app = open();
    const sessions = app.api.list();
    for (const { id, cwd } of [a, b]) {
      assert.equal(sessions.find((session) => session.id === id)?.archived, 1);
      assert.equal(git(cwd, "status", "--porcelain"), "");
    }
    assert.equal(readFileSync(join(a.cwd, path), "utf8"), theirs);
    assert.equal(git(integration, "rev-parse", "HEAD").trim(), after.head);
    assert.equal(git(integration, "status", "--porcelain"), "");
    assert.equal(readFileSync(join(integration, path), "utf8"), resolved);
    assert.equal(file(), resolved);
    assert.deepEqual(app.api.detail(a.id), historyA);
    assert.deepEqual(
      await app.api.diff(b.id, conflict.rev, after.rev, path, path),
      {
        before: markers,
        after: resolved,
      },
    );
    checkOriginal();
  },
);
