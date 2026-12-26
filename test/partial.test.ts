import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, expect, vi, type TestContext } from "vitest";
import { Service } from "../src/service.ts";

async function fixture({ onTestFinished }: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "grove-partial-"));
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
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });
  git(repo, "init", "-q");
  const path = "a b.txt";
  writeFileSync(join(repo, path), "base\n");
  git(repo, "add", path);
  git(
    repo,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "commit",
    "-qm",
    "base",
  );
  const { id, cwd } = await app.api.create(repo, "Review");
  const file = join(cwd, path);
  return {
    repo,
    git,
    path,
    cwd,
    id,
    file,
    app,
    async restartAfterGc() {
      await app.shutdown();
      app.store.db.close();
      // A discarded hunk lives only on disk. Undo still needs its exact blob
      // to verify the file when no post-discard snapshot has been taken.
      git(cwd, "gc", "--prune=now");
      app = new Service(db, () => {});
      return app;
    },
  };
}

test(
  "既存のステージと他人の編集を保護し、差分単位のステージ・破棄を再起動後にも復旧できる",
  { timeout: 60000 },
  async (context) => {
    const setup = await fixture(context);
    const { repo, git, path, cwd, id, file } = setup;
    let app = setup.app;
    const middle = Array.from({ length: 12 }, (_, i) => "line" + i).join(
      "\r\n",
    );
    const original = "最初\r\n" + middle + "\r\nlast";
    const working = "編集\r\n" + middle + "\r\n末尾\r\n";
    writeFileSync(file, original);
    writeFileSync(join(cwd, "other"), "staged");
    git(cwd, "add", path, "other");
    writeFileSync(file, working);
    const { rev } = await app.api.inspect(id);
    const preview = await app.api.partialPreview(id, path, rev);
    expect(preview.hunks).toHaveLength(2);
    const apply = (action: "stage" | "discard", position: number) =>
      app.api.partialApply(id, path, rev, preview.token, position, action);
    const indexFile = git(cwd, "rev-parse", "--git-path", "index").trim();
    const indexLock = indexFile + ".lock";
    writeFileSync(indexLock, "foreign");
    await expect(apply("stage", 0)).rejects.toThrow("EEXIST");
    expect(readFileSync(indexLock, "utf8")).toBe("foreign");
    rmSync(indexLock);
    async function verifyDirectorySyncFailure() {
      const parent = await open(dirname(indexFile), "r");
      const expected = await parent.stat();
      const prototype: FileHandle = Object.getPrototypeOf(parent);
      await parent.close();
      const sync = prototype.sync;
      let stagedAtSync: string | undefined;
      let lockedAtSync: boolean | undefined;
      const fault = vi
        .spyOn(prototype, "sync")
        .mockImplementation(async function (this: FileHandle) {
          const stat = await this.stat();
          if (stat.dev === expected.dev && stat.ino === expected.ino) {
            stagedAtSync = git(cwd, "show", ":" + path);
            lockedAtSync = existsSync(indexLock);
            throw Object.assign(Error("disk full"), { code: "ENOSPC" });
          }
          await sync.call(this);
        });
      try {
        await expect(apply("stage", 0)).rejects.toThrow(
          /書き込み済み.*永続化.*ENOSPC/,
        );
      } finally {
        fault.mockRestore();
      }
      expect(stagedAtSync).toBe("編集\r\n" + middle + "\r\nlast");
      expect(lockedAtSync).toBe(false);
      const recovery = app.api.partialLast(id);
      expect(recovery?.action).toBe("stage");
      await app.api.partialUndo(id, recovery!.key);
      expect(git(cwd, "show", ":" + path)).toBe(original);
    }
    if (process.platform === "linux") await verifyDirectorySyncFailure();
    await apply("stage", 0);
    expect(git(cwd, "show", ":" + path)).toBe("編集\r\n" + middle + "\r\nlast");
    expect(git(cwd, "show", ":other")).toBe("staged");
    expect(readFileSync(file, "utf8")).toBe(working);
    await expect(apply("discard", 1)).rejects.toThrow("変わりました");
    const staged = app.api.partialLast(id);
    expect(staged?.action).toBe("stage");
    await app.api.partialUndo(id, staged!.key);
    expect(git(cwd, "show", ":" + path)).toBe(original);
    expect(app.api.partialLast(id)).toBeUndefined();
    writeFileSync(file, "human");
    await expect(apply("discard", 1)).rejects.toThrow("変わりました");
    expect(readFileSync(file, "utf8")).toBe("human");
    writeFileSync(file, working);
    const discarded = "編集\r\n" + middle + "\r\nlast";
    const replacement = execFileSync("git", ["hash-object", "--stdin"], {
      cwd,
      encoding: "utf8",
      input: discarded,
    }).trim();
    const retained = "refs/ade/partial/" + replacement;
    // Force a ref namespace collision; the new blob cannot be pinned.
    git(cwd, "update-ref", retained + "/reserved", "HEAD");
    await expect(apply("discard", 1)).rejects.toThrow("update-ref");
    expect(readFileSync(file, "utf8")).toBe(working);
    expect(app.api.partialLast(id)).toBeUndefined();
    expect(existsSync(indexLock)).toBe(false);
    git(cwd, "update-ref", "-d", retained + "/reserved");
    await apply("discard", 1);
    expect(git(cwd, "rev-parse", "--verify", retained).trim()).toBe(
      replacement,
    );
    expect(readFileSync(file, "utf8")).toBe(discarded);
    expect(git(cwd, "show", ":" + path)).toBe(original);
    app = await setup.restartAfterGc();
    const recovery = app.api.partialLast(id);
    expect(recovery?.action).toBe("discard");
    const restore = () => app.api.partialUndo(id, recovery!.key);
    chmodSync(file, 0o755);
    await expect(restore()).rejects.toThrow("実行権");
    chmodSync(file, 0o644);
    await restore();
    expect(readFileSync(file, "utf8")).toBe(working);
    expect(git(repo, "show", ":" + path)).toBe("base\n");
    expect(readFileSync(join(repo, path), "utf8")).toBe("base\n");
    expect(existsSync(indexLock)).toBe(false);
    writeFileSync(file, "new\r@@ -2 +1 @@\u2028@@ -5 +3 @@\nkeep\n");
    const injected = await app.api.inspect(id);
    expect(
      (await app.api.partialPreview(id, path, injected.rev)).hunks,
    ).toHaveLength(1);
  },
);

test.for([
  {
    name: "ステージ済みの空ファイルへの追加",
    staged: "",
    work: "追加\r\n終端",
  },
  { name: "全行の削除", staged: "先頭\r\n削除", work: "" },
])(
  "$name で0行側の開始位置とステージ・破棄・復旧後の内容を保つ",
  { timeout: 30000 },
  async ({ staged, work }, context) => {
    const { git, path, cwd, id, file, app } = await fixture(context);
    writeFileSync(file, staged);
    git(cwd, "add", "--", path);
    writeFileSync(file, work);
    const { rev } = await app.api.inspect(id);
    const readIndex = () => git(cwd, "show", ":" + path);
    for (const action of ["stage", "discard"] as const) {
      const preview = await app.api.partialPreview(id, path, rev);
      expect(preview.hunks).toHaveLength(1);
      expect(preview.hunks[0].before).toEqual({
        start: 0,
        count: staged ? 2 : 0,
      });
      expect(preview.hunks[0].after).toEqual({ start: 0, count: work ? 2 : 0 });
      await app.api.partialApply(id, path, rev, preview.token, 0, action);
      const expected = action === "stage" ? work : staged;
      expect(readIndex()).toBe(expected);
      expect(readFileSync(file, "utf8")).toBe(expected);
      const recovery = app.api.partialLast(id);
      expect(recovery?.action).toBe(action);
      await app.api.partialUndo(id, recovery!.key);
      expect(readIndex()).toBe(staged);
      expect(readFileSync(file, "utf8")).toBe(work);
      expect(app.api.partialLast(id)).toBeUndefined();
    }
  },
);

test("レビュー一覧が空でもインデックスだけ異なるファイルを選択して部分ステージできる", async (context) => {
  const { app, cwd, file, git, path, id } = await fixture(context);
  writeFileSync(file, "index only\n");
  git(cwd, "add", "--", path);
  writeFileSync(file, "base\n");
  const { rev } = await app.api.inspect(id);
  const base = git(cwd, "rev-parse", "HEAD").trim();
  expect(await app.api.changes(id, base, rev)).toEqual([]);
  expect(await app.api.partialPaths(id, rev)).toEqual([path]);
  const { token } = await app.api.partialPreview(id, path, rev);
  await app.api.partialApply(id, path, rev, token, 0, "stage");
  expect(git(cwd, "show", ":" + path)).toBe("base\n");
  expect(await app.api.partialPaths(id, rev)).toEqual([]);
});
