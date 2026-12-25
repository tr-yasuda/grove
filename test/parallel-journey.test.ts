import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test, vi } from "vitest";
import { Service } from "../src/service.ts";

function git(cwd: string, ...args: string[]) {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "-c",
      "commit.gpgSign=false",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  ).trim();
}

test(
  "並行作業中にRPC IDが重複しても古い承認を拒否し、入力とコミットを作業先ごとに分離する",
  { skip: process.platform === "win32", timeout: 30000 },
  async ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), "grove-parallel-"));
    const repo = join(root, "repo");
    const db = join(root, "history.sqlite");
    const log = join(root, "approvals");
    let app: Service;
    onTestFinished(async () => {
      try {
        await app?.shutdown();
        app?.store.db.close();
      } finally {
        vi.unstubAllEnvs();
        rmSync(root, { recursive: true, force: true });
      }
    });
    const peer = join(root, "codex.ts");
    copyFileSync(
      join(import.meta.dirname, "fixtures", "parallel-codex.ts"),
      peer,
    );
    chmodSync(peer, 0o755);
    symlinkSync(peer, join(root, "codex"));
    writeFileSync(log, "");
    vi.stubEnv("PATH", root + delimiter + process.env.PATH);
    vi.stubEnv("GROVE_FAKE", "1");
    vi.stubEnv("GROVE_APPROVAL_LOG", log);
    vi.stubEnv("ADE_WORKTREES", join(root, "worktrees"));
    mkdirSync(repo);
    const file = "shared.txt";
    const read = (cwd: string) => readFileSync(join(cwd, file), "utf8");
    git(repo, "init", "-q");
    writeFileSync(join(repo, file), "base\n");
    git(repo, "add", file);
    git(repo, "commit", "-qm", "base");
    const base = git(repo, "rev-parse", "HEAD");
    writeFileSync(join(repo, file), "local staged\n");
    git(repo, "add", file);
    writeFileSync(join(repo, file), "local unstaged\n");
    const scratch = join(repo, "scratch.txt");
    writeFileSync(scratch, "untracked draft\n");
    const index = git(repo, "ls-files", "--stage");
    const branch = git(repo, "symbolic-ref", "HEAD");
    function assertOriginalCheckout() {
      assert.equal(git(repo, "rev-parse", "HEAD"), base);
      assert.equal(git(repo, "symbolic-ref", "HEAD"), branch);
      assert.equal(git(repo, "ls-files", "--stage"), index);
      assert.equal(git(repo, "show", ":" + file), "local staged");
      assert.equal(read(repo), "local unstaged\n");
      assert.equal(readFileSync(scratch, "utf8"), "untracked draft\n");
      assert.equal(
        git(repo, "status", "--porcelain=v1", "--untracked-files=all"),
        "MM shared.txt\n?? scratch.txt",
      );
    }

    app = new Service(db, () => {});
    const a = await app.api.create(repo, "A");
    const b = await app.api.create(repo, "B");
    assert.notEqual(a.cwd, b.cwd);
    assertOriginalCheckout();
    for (const { cwd } of [a, b]) {
      assert.equal(read(cwd), "base\n");
      assert.equal(git(cwd, "status", "--porcelain=v1"), "");
    }
    const wait = (check: () => void) =>
      vi.waitFor(check, { timeout: 10000, interval: 15 });
    const ask = (id: string) => app.api.detail(id).asks[0];
    const stale = (id: string, key: string) =>
      assert.rejects(() => app.api.answer(id, key, "accept"), /期限/);
    app.api.run(a.id, "A");
    app.api.run(b.id, "B");
    await wait(() => {
      assert.equal(ask(a.id)?.kind, "approval");
      assert.equal(ask(b.id)?.kind, "input");
    });
    const approval = ask(a.id).id;
    const input = ask(b.id).id;
    await stale(b.id, approval);
    await stale(a.id, input);
    assert.equal(app.store.get(a.id).state, "waiting");
    assert.equal(app.store.get(b.id).state, "waiting");

    await app.api.answer(b.id, input, "日本語の回答");
    await stale(b.id, input);
    await wait(() => assert.ok(!app.tasks.has(b.id)));
    assert.equal(app.store.get(b.id).state, "completed");
    assert.equal(read(b.cwd), "日本語の回答\n");
    assert.equal(ask(a.id).id, approval);
    app.api.interrupt(a.id);
    await stale(a.id, approval);
    await wait(() => assert.ok(!app.tasks.has(a.id)));
    assert.equal(app.store.get(a.id).state, "interrupted");
    app.api.run(a.id, "resume A");
    await wait(() => assert.equal(ask(a.id)?.kind, "approval"));
    const next = ask(a.id).id;
    await stale(a.id, approval);
    assert.equal(read(a.cwd), "base\n");
    assert.equal(readFileSync(log, "utf8"), "");
    await app.api.answer(a.id, next, "accept");
    await stale(a.id, next);
    await wait(() => assert.equal(app.tasks.size, 0));
    assert.equal(app.store.get(a.id).state, "completed");
    assert.equal(readFileSync(log, "utf8"), "accepted\n");
    git(a.cwd, "commit", "-qam", "A only");
    assert.equal(git(a.cwd, "show", "HEAD:" + file), "A");
    assert.equal(git(b.cwd, "rev-parse", "HEAD"), base);
    assertOriginalCheckout();

    await app.shutdown();
    app.store.db.close();
    app = new Service(db, () => {});
    for (const [session, expected] of [
      [a, "A\n"],
      [b, "日本語の回答\n"],
    ] as const) {
      const history = app.api.detail(session.id);
      const approvals = history.events.filter((e) => e.kind === "approval");
      assert.equal(approvals.length, session === a ? 2 : 0);
      assert.deepEqual(
        history.events.filter((e) => e.kind === "decision").map((e) => e.text),
        session === a ? [`#${approvals[1].seq} accept`] : [],
      );
      assert.equal(history.asks.length, 0);
      assert.equal(read(session.cwd), expected);
      const { rev } = await app.api.inspect(session.id);
      assert.deepEqual(await app.api.diff(session.id, base, rev, file, file), {
        before: "base\n",
        after: expected,
      });
      app.api.archive(session.id, true);
    }
    assertOriginalCheckout();
  },
);
