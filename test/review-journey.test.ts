import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test, vi } from "vitest";
import { Service } from "../src/service.ts";
import type { Comment } from "../src/store.ts";

test(
  "改名と削除を含む差分にコメントし、古い一括送信を拒否した後で保存済みの3版を比較する",
  { timeout: 30000, skip: process.platform === "win32" },
  async ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), "grove-review-"));
    onTestFinished(() => {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    });
    const fixture = join(import.meta.dirname, "fixtures");
    accessSync(join(fixture, "codex"), constants.X_OK);
    vi.stubEnv("PATH", fixture + delimiter + process.env.PATH);
    vi.stubEnv("GROVE_FAKE", "1");
    vi.stubEnv("ADE_WORKTREES", join(root, "worktrees"));
    const log = join(root, "requests.jsonl");
    vi.stubEnv("GROVE_FIXTURE_REVIEW_LOG", log);

    const repo = join(root, "repo");
    mkdirSync(repo);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    const original = "header\n東京\n大阪\nfooter\n";
    const removed = "legacy\nextra\n";
    writeFileSync(join(repo, "original.txt"), original);
    writeFileSync(join(repo, "legacy.txt"), removed);
    git("add", ".");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "commit",
      "-qm",
      "base",
    );

    const open = () => new Service(join(root, "app.sqlite"), () => {});
    let app = open();
    onTestFinished(async () => {
      await app.shutdown();
      app.store.db.close();
    });
    async function reopen() {
      await app.shutdown();
      app.store.db.close();
      app = open();
    }
    const { id, cwd, base } = await app.api.create(repo, "Review");
    async function run(prompt: string, ids: string[] = []) {
      app.api.run(id, prompt, ids);
      await vi.waitFor(() => assert(!app.tasks.has(id)), {
        timeout: 10000,
        interval: 10,
      });
      return app.store.get(id).state;
    }
    assert.equal(await run("create file"), "completed");
    const file = "hello.ts";
    const renamed = "都市 一覧.txt";
    const move = (from: string, to: string) =>
      renameSync(join(cwd, from), join(cwd, to));
    move("original.txt", renamed);
    rmSync(join(cwd, "legacy.txt"));
    const first = '// greet\nexport const greeting = "Hi"\n// end\n';
    writeFileSync(join(cwd, file), first);
    const { rev: target } = await app.api.inspect(id);
    const changes = await app.api.changes(id, base, target);
    assert.equal(changes.length, 3);
    const drafts: Comment[] = [
      {
        base,
        target,
        path: renamed,
        oldPath: "original.txt",
        side: "new",
        start: 2,
        end: 3,
        code: "東京\n大阪",
        text: "都市の順序を確認",
      },
      {
        base,
        target,
        path: "legacy.txt",
        oldPath: "legacy.txt",
        side: "old",
        start: 1,
        end: 2,
        code: "legacy\nextra",
        text: "削除の影響を確認",
      },
      {
        base,
        target,
        path: file,
        oldPath: file,
        side: "new",
        start: 1,
        end: 2,
        code: '// greet\nexport const greeting = "Hi"',
        text: "Use Hello, world!",
      },
    ];
    for (const [i, note] of drafts.entries()) {
      const { path, oldPath } = note;
      assert(
        changes.some(
          (c) =>
            c.path === path &&
            c.oldPath === oldPath &&
            c.status === ["R", "D", "A"][i],
        ),
      );
      const diff = await app.api.diff(id, base, target, path, oldPath);
      assert.equal(diff.before, [original, removed, ""][i]);
      assert.equal(diff.after, [original, "", first][i]);
      app.api.note(id, note);
    }
    const saved = app.api.detail(id).notes;
    const ids = saved.map((note) => note.id);
    const requests = () =>
      readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    move(renamed, "moved.txt");
    assert.equal(await run("", ids), "failed");
    assert(
      app.api
        .detail(id)
        .events.some(
          (event) =>
            event.kind === "error" && event.text.includes("差分が更新"),
        ),
    );
    assert.equal(requests().length, 1);
    await reopen();
    assert.deepEqual(app.api.detail(id).notes, saved);
    assert.equal(readFileSync(join(cwd, "moved.txt"), "utf8"), original);
    assert.equal(readFileSync(join(cwd, file), "utf8"), first);

    // Restore the exact reviewed tree before explicitly retrying the same batch.
    move("moved.txt", renamed);
    assert.equal((await app.api.inspect(id)).rev, target);
    assert.equal(await run("", ids), "completed");
    const wire = requests();
    assert.equal(wire.length, 2);
    assert.equal(wire[1].length, 1);
    const prompt = wire[1][0].text;
    assert.deepEqual(JSON.parse(prompt.split("\n").at(-1)), drafts);
    const second = 'export const greeting = "Hello, world!"\n';
    const middle = (await app.api.inspect(id)).rev;
    const third = 'export const greeting = "こんにちは"\n';
    await app.api.write(id, file, second, third);
    const latest = (await app.api.inspect(id)).rev;
    await reopen();
    const history = app.api.detail(id);
    assert.deepEqual(
      history.events.filter((e) => e.kind === "user").map((e) => e.text),
      ["create file", prompt],
    );
    assert.deepEqual(
      history.notes.map((n) => ({ ...n, delivery: "draft", sent: 0 })),
      saved,
    );
    assert(history.notes.every((n) => n.delivery === "sent" && n.sent > 0));
    for (const rev of [target, middle, latest])
      assert(history.points.some((p) => p.rev === rev));
    assert.deepEqual(await app.api.diff(id, target, latest, file, file), {
      before: first,
      after: third,
    });
    assert.deepEqual(await app.api.diff(id, middle, latest, file, file), {
      before: second,
      after: third,
    });
    assert.equal((await app.api.inspect(id)).rev, latest);
    assert.deepEqual(app.api.detail(id), history);
    assert.equal(requests().length, 2);
  },
);
