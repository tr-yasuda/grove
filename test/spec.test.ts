import { test } from "vitest";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Service } from "../src/service.ts";

// Replay the two counterexample shapes that require *two live* request
// queues. Both protocol peers use the same wire ID (1) on every turn.
test(
  "Sessions.qntに従い、使用済みの識別子や他セッションの識別子では保留中の要求に回答できない",
  {
    skip: process.platform === "win32",
    timeout: 30000,
  },
  async (testContext) => {
    const dir = mkdtempSync(join(tmpdir(), "grove-model-"));
    const repo = join(dir, "repo");
    mkdirSync(repo);
    process.env.PATH =
      join(import.meta.dirname, "fixtures") + delimiter + process.env.PATH;
    process.env.GROVE_FAKE = "1";
    process.env.ADE_WORKTREES = join(dir, "trees");
    execFileSync("git", ["init", "-q"], { cwd: repo });
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=t@example.com",
        "commit",
        "--allow-empty",
        "-qm",
        "initial",
      ],
      { cwd: repo },
    );
    const app = new Service(join(dir, "db"), () => {});
    const api = app.api;
    async function until(ok: () => boolean) {
      const deadline = Date.now() + 8000;
      while (!ok()) {
        assert(Date.now() < deadline, "request timed out");
        await sleep(10);
      }
    }
    testContext.onTestFinished(async () => {
      for (const task of app.tasks.values()) {
        task.cancelled = true;
        task.agent.close();
      }
      await until(() => app.tasks.size === 0);
      app.store.db.close();
      rmSync(dir, { force: true, recursive: true });
    });
    const a = await api.create(repo, "A");
    const b = await api.create(repo, "B");
    const ticket = (id: string) => api.detail(id).asks[0];
    api.archive(a.id, true);
    assert.throws(
      () => app.store.add({ ...a, id: "alias" }),
      /UNIQUE constraint failed: sessions.cwd/,
    );
    api.archive(a.id, false);
    api.run(a.id, "approval");
    api.run(b.id, "approval");
    await until(
      () =>
        ticket(a.id)?.kind === "approval" && ticket(b.id)?.kind === "approval",
    );
    const first = ticket(a.id).id,
      other = ticket(b.id).id;
    assert.notEqual(first, other);
    await assert.rejects(() => api.answer(b.id, first, "decline"));
    assert.equal(ticket(b.id).id, other);
    await api.answer(a.id, first, "decline");
    await until(() => ticket(a.id)?.kind === "input");
    const next = ticket(a.id).id;
    await assert.rejects(() => api.answer(a.id, first, "decline"));
    assert.equal(ticket(a.id).id, next);
    await api.answer(a.id, next, "one");
    await api.answer(a.id, ticket(a.id).id, "two");
    await until(() => !app.tasks.has(a.id));
    assert.equal(app.store.get(a.id).state, "completed");
    assert.equal(app.store.get(b.id).state, "waiting");
    api.run(a.id, "approval");
    await until(() => ticket(a.id)?.kind === "approval");
    assert.notEqual(ticket(a.id).id, first);
    await assert.rejects(() => api.answer(a.id, first, "decline"));
    assert.equal(ticket(b.id).id, other);
  },
);
