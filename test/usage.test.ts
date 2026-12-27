import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { it, expect, vi } from "vitest";
import { Service } from "../src/service.ts";
import { recordUsage, startUsage } from "../src/persistence/usage.ts";
import { limitsMethod, tokenMethod } from "../src/modules/codex/usage.ts";

it(
  "利用量を確認済みターンからだけ記録し、再起動後も履歴を維持して未対応ターンに前回値を流用しない",
  { timeout: 30000, skip: process.platform === "win32" },
  async ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), "grove-usage-"));
    const repo = join(root, "repo");
    mkdirSync(repo);
    vi.stubEnv(
      "PATH",
      join(import.meta.dirname, "fixtures") + delimiter + process.env.PATH,
    );
    vi.stubEnv("GROVE_FAKE", "1");
    vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
    const db = join(root, "app.sqlite");
    let app = new Service(db, () => {});
    onTestFinished(async () => {
      await app.shutdown();
      app.store.db.close();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    });
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    writeFileSync(join(repo, "a"), "base");
    git("add", "a");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "commit",
      "-qm",
      "base",
    );
    const { id } = await app.api.create(repo, "test");
    const run = async (prompt: string) => {
      app.api.run(id, prompt);
      await vi.waitFor(() => expect(app.tasks.has(id)).toBe(false), {
        timeout: 10000,
      });
      expect(app.store.get(id).state).toBe("completed");
    };
    await run("usage");
    const latest = app.api.detail(id).usage;
    expect(latest?.tokens?.total.totalTokens).toBe(19);
    expect(latest?.quotas[0].primary?.usedPercent).toBe(27);
    expect(JSON.stringify(latest)).not.toContain("secret");
    await app.shutdown();
    app.store.db.close();
    app = new Service(db, () => {});
    expect(app.api.detail(id).usage).toEqual(latest);
    // Simulate a usage-only storage outage. Starting a turn must not rely on
    // a best-effort marker; the user request and run identity are durable.
    app.store.db
      .exec(`CREATE TEMP TRIGGER block_usage BEFORE INSERT ON codex_usage
      BEGIN SELECT RAISE(ABORT, 'usage storage unavailable'); END`);
    await run("usage");
    expect(app.api.detail(id).usage).toBeUndefined();
    await run("already completed");
    expect(app.api.detail(id).usage).toBeUndefined();
    await app.shutdown();
    app.store.db.close();
    app = new Service(db, () => {});
    expect(app.api.detail(id).usage).toBeUndefined();
    const history = app.api.usageHistory(id);
    expect(history.entries.map((row) => row.method)).toEqual([
      limitsMethod,
      tokenMethod,
    ]);
    expect(history.entries[0].usage).toEqual(latest);
    expect(app.api.usageHistory("elsewhere").entries).toHaveLength(0);
    startUsage(app.store.db, id, "next");
    for (let i = 0; i < 30; i++)
      recordUsage(app.store.db, id, tokenMethod, { quotas: [] }, "next");
    const page = app.api.usageHistory(id);
    expect(page.entries).toHaveLength(30);
    expect(app.api.usageHistory(id, page.next)).toEqual(history);
    recordUsage(
      app.store.db,
      id,
      limitsMethod,
      { quotas: [{ id: "late" }] },
      "previous",
    );
    expect(app.api.detail(id).usage).toEqual({ quotas: [] });
  },
);

it("実行IDのない旧形式の利用量は移行後も履歴だけに残す", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "grove-usage-migration-"));
  const path = join(root, "store.sqlite");
  let service = new Service(path, () => {});
  onTestFinished(() => {
    service.store.db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const id = "legacy";
  service.store.add({
    id,
    name: id,
    cwd: id,
    repo: id,
    base: "base",
    state: "ready",
    archived: 0,
  });
  const db = service.store.db;
  db.exec(`DROP INDEX usage_by_run;
    ALTER TABLE sessions DROP COLUMN codex_run;
    ALTER TABLE codex_usage DROP COLUMN run_id;`);
  db.prepare(
    "INSERT INTO codex_usage(sid,method,observed,body) VALUES(?,?,?,?)",
  ).run(id, tokenMethod, 1, JSON.stringify({ quotas: [] }));
  db.close();
  service = new Service(path, () => {});
  expect(service.api.detail(id).usage).toBeUndefined();
  expect(service.api.usageHistory(id).entries[0].usage).toEqual({ quotas: [] });
});

it("破損した利用量の記録に前回値を表示せず、ほかの履歴は開ける", () => {
  const app = new Service(":memory:", () => {});
  try {
    const id = "sample";
    app.store.add({
      id,
      name: "注文",
      cwd: "/worktree",
      repo: "/repo",
      base: "base",
      state: "completed",
      archived: 0,
    });
    const runId = "run-2";
    startUsage(app.store.db, id, runId);
    recordUsage(app.store.db, id, tokenMethod, { quotas: [] }, "run-1");
    app.store.db
      .prepare(
        "INSERT INTO codex_usage(sid,method,observed,body,run_id) VALUES(?,?,?,?,?)",
      )
      .run(id, tokenMethod, 123, "{unreadable", runId);
    expect(app.api.detail(id)).not.toHaveProperty("usage");
    expect(app.api.usageHistory(id).entries.map(({ usage }) => usage)).toEqual([
      undefined,
      { quotas: [] },
    ]);
  } finally {
    app.store.db.close();
  }
});
