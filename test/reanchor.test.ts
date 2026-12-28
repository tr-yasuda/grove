import { errorWithMessage } from "./errorWithMessage.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect, vi } from "vitest";
import { Service } from "../src/service.ts";

test(
  "旧版の下書きだけを同じ比較元・抜粋で引き継ぎ、保存失敗や競合時は旧版を残す",
  { timeout: 30000 },
  async ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), "grove-reanchor-"));
    const repo = join(root, "repo");
    mkdirSync(repo);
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
    const path = "table.txt";
    writeFileSync(join(repo, path), "old\n");
    git("add", path);
    git(...testGitIdentity, "commit", "-qm", "base");
    const { id, cwd, base } = await app.api.create(repo, "Review");
    const file = join(cwd, path);
    writeFileSync(file, "one\ntwo\n");
    const { rev: previous } = await app.api.inspect(id);
    app.api.note(id, {
      base,
      target: previous,
      path,
      oldPath: path,
      side: "new",
      start: 1,
      end: 2,
      code: "one\ntwo",
      text: "要確認",
    });
    const [original] = app.store.notes(id);
    const first = (await app.api.changes(id, base, previous, true))[0].version;
    expect(first).toBeTruthy();
    writeFileSync(join(cwd, "other"), "new");
    const { rev: other } = await app.api.inspect(id);
    expect(
      (await app.api.changes(id, base, other, true)).find(
        (change) => change.path === path,
      )?.version,
    ).toBe(first);
    writeFileSync(file, "header\none\ntwo\n");
    const { rev: target } = await app.api.inspect(id);
    expect(
      (await app.api.changes(id, base, target, true)).find(
        (change) => change.path === path,
      )?.version,
    ).not.toBe(first);
    const move = () => app.api.reanchor(id, original.id, previous, target, 2);
    await expect(
      app.api.reanchor(id, original.id, previous, other, 1),
    ).rejects.toThrow(errorWithMessage("再取得"));
    await expect(
      app.api.reanchor(id, original.id, previous, target, 1),
    ).rejects.toThrow(errorWithMessage("行とコード"));
    app.store.db.exec(
      "CREATE TRIGGER reject_move BEFORE INSERT ON notes BEGIN SELECT RAISE(ABORT,'disk full'); END",
    );
    await expect(move()).rejects.toThrow(errorWithMessage("disk full"));
    expect(app.store.notes(id)).toEqual([original]);
    app.store.db.exec("DROP TRIGGER reject_move");
    const movedId = await move();
    await expect(move()).rejects.toThrow(errorWithMessage("下書き"));
    await app.shutdown();
    app.store.db.close();
    app = new Service(db, () => {});
    const [moved] = app.store.notes(id);
    expect(moved.id).not.toBe(original.id);
    expect(movedId).toBe(moved.id);
    expect(moved).toEqual({
      ...original,
      id: moved.id,
      target,
      start: 2,
      end: 3,
    });
    app.store.beginReview(id, [moved], [], target, "確認");
    const retry = () => app.api.reanchor(id, moved.id, target, previous, 1);
    await expect(retry()).rejects.toThrow(errorWithMessage("下書き"));
    app.store.db
      .prepare("UPDATE notes SET delivery='uncertain' WHERE id=?")
      .run(moved.id);
    await expect(retry()).rejects.toThrow(errorWithMessage("下書き"));
    expect(app.store.notes(id)[0].delivery).toBe("uncertain");
  },
);
