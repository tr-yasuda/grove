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
  "セッション間のマージで競合した全ステージを再起動後も保持し、解消結果を各スナップショットと比較できる",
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
    const a = await app.api.create(repo, "A");
    const b = await app.api.create(repo, "B");
    commit(a.cwd, theirs);
    commit(b.cwd, ours);
    const incoming = await app.api.inspect(a.id);
    const before = await app.api.inspect(b.id);
    const historyA = app.api.detail(a.id);
    git(repo, "merge", "--ff-only", incoming.head);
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
    inB("add", path);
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
    for (const cwd of [repo, a.cwd]) {
      assert.equal(git(cwd, "rev-parse", "HEAD").trim(), incoming.head);
      assert.equal(git(cwd, "status", "--porcelain"), "");
      assert.equal(readFileSync(join(cwd, path), "utf8"), theirs);
    }
  },
);
