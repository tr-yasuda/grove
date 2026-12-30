import { errorWithMessage } from "./errorWithMessage.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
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
  git(repo, ...testGitIdentity, "commit", "-qm", "base");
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

test("部分ステージの保存に失敗しても共有インデックスを保ち、再試行でも分割形式を使う", async (context) => {
  const { repo, git, path, cwd, id, file, app } = await fixture(context);
  git(repo, "config", "core.splitIndex", "true");
  git(repo, "config", "splitIndex.maxPercentChange", "0");
  writeFileSync(file, "staged\n");
  writeFileSync(join(cwd, "other"), "別ファイルのステージ\n");
  git(cwd, "add", "--", path, "other");
  git(repo, "config", "splitIndex.sharedIndexExpire", "now");
  const index = git(
    cwd,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  ).trim();
  const sharedIndex = () =>
    git(
      cwd,
      "rev-parse",
      "--path-format=absolute",
      "--shared-index-path",
    ).trim();
  const originalShared = sharedIndex();
  expect(originalShared).not.toBe("");
  const savedIndex = readFileSync(index);
  const savedShared = readFileSync(originalShared);
  writeFileSync(file, "worktree\n");
  const { rev } = await app.api.inspect(id);
  const { token, hunks } = await app.api.partialPreview(id, path, rev);
  expect(hunks).toHaveLength(1);
  const stage = () => app.api.partialApply(id, path, rev, token, 0, "stage");

  app.store.db.exec(`
    CREATE TRIGGER prevent_partial_stage BEFORE INSERT ON partial_recovery
    BEGIN SELECT RAISE(ABORT, '部分ステージの保存を拒否しました'); END;
  `);
  await expect(stage()).rejects.toThrow(
    errorWithMessage("部分ステージの保存を拒否しました"),
  );
  expect(existsSync(index + ".lock")).toBe(false);
  expect(readFileSync(index)).toEqual(savedIndex);
  expect(readFileSync(originalShared)).toEqual(savedShared);
  expect(sharedIndex()).toBe(originalShared);
  expect(git(cwd, "show", ":" + path)).toBe("staged\n");
  expect(git(cwd, "show", ":other")).toBe("別ファイルのステージ\n");

  app.store.db.exec("DROP TRIGGER prevent_partial_stage");
  await stage();
  const appliedShared = sharedIndex();
  expect(appliedShared).not.toBe("");
  expect(appliedShared).not.toBe(originalShared);
  expect(existsSync(appliedShared)).toBe(true);
  expect(git(cwd, "show", ":" + path)).toBe("worktree\n");
  expect(git(cwd, "show", ":other")).toBe("別ファイルのステージ\n");
  expect(readFileSync(originalShared)).toEqual(savedShared);
  expect(readFileSync(file, "utf8")).toBe("worktree\n");
  expect(git(repo, "config", "--get", "splitIndex.sharedIndexExpire")).toBe(
    "now\n",
  );
});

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
    await expect(apply("stage", 0)).rejects.toThrow(errorWithMessage("EEXIST"));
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
          errorWithMessage(/書き込み済み.*永続化.*ENOSPC/),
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
    await expect(apply("discard", 1)).rejects.toThrow(
      errorWithMessage("変わりました"),
    );
    const staged = app.api.partialLast(id);
    expect(staged?.action).toBe("stage");
    await app.api.partialUndo(id, staged!.key);
    expect(git(cwd, "show", ":" + path)).toBe(original);
    expect(app.api.partialLast(id)).toBeUndefined();
    writeFileSync(file, "human");
    await expect(apply("discard", 1)).rejects.toThrow(
      errorWithMessage("変わりました"),
    );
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
    await expect(apply("discard", 1)).rejects.toThrow(
      errorWithMessage("update-ref"),
    );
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
    await expect(restore()).rejects.toThrow(errorWithMessage("実行権"));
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

test.for(["stage", "discard"] as const)(
  "%s の復元後に SQLite の記録削除だけが失敗しても、再起動後に追記を保持して復旧できる",
  async (action, context) => {
    const setup = await fixture(context);
    const { app, id, cwd, file, path, git } = setup;
    const original = "base\n";
    const work = "作業中の変更\n";
    writeFileSync(file, work);
    const { rev } = await app.api.inspect(id);
    const { token } = await app.api.partialPreview(id, path, rev);
    await app.api.partialApply(id, path, rev, token, 0, action);
    const record = app.api.partialLast(id);
    if (!record) throw Error("元に戻す操作を取得できません。");
    app.store.db
      .exec(`CREATE TRIGGER fail_undo_cleanup BEFORE DELETE ON partial_recovery
      BEGIN SELECT RAISE(ABORT, '復旧記録を削除できない'); END;`);
    await expect(app.api.partialUndo(id, record.key)).resolves.toEqual({
      status: "recovery-pending",
    });
    expect(git(cwd, "show", ":" + path)).toBe(original);
    expect(readFileSync(file, "utf8")).toBe(work);
    expect(app.api.partialLast(id)).toEqual(record);
    app.store.db.exec("DROP TRIGGER fail_undo_cleanup");
    writeFileSync(join(cwd, "unrelated.txt"), "追加のステージ済み変更\n");
    git(cwd, "add", "--", "unrelated.txt");
    const reopened = await setup.restartAfterGc();
    const index = git(
      cwd,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index",
    ).trim();
    const indexIdentity = lstatSync(index).ino;
    const fileIdentity = lstatSync(file).ino;
    await reopened.api.partialUndo(id, record.key);
    expect(reopened.api.partialLast(id)).toBeUndefined();
    expect(git(cwd, "show", ":unrelated.txt")).toBe("追加のステージ済み変更\n");
    expect(git(cwd, "show", ":" + path)).toBe(original);
    expect(readFileSync(file, "utf8")).toBe(work);
    expect(lstatSync(index).ino).toBe(indexIdentity);
    expect(lstatSync(file).ino).toBe(fileIdentity);
  },
);

test.for(["stage", "discard"] as const)(
  "%s の復元記録が残っていても、対象パスに加えた別の変更を再試行で上書きしない",
  async (action, context) => {
    const { app, id, cwd, file, path, git } = await fixture(context);
    writeFileSync(file, "作業中の変更\n");
    const { rev } = await app.api.inspect(id);
    const { token } = await app.api.partialPreview(id, path, rev);
    await app.api.partialApply(id, path, rev, token, 0, action);
    const record = app.api.partialLast(id);
    if (!record) throw Error("元に戻す操作を取得できません。");
    app.store.db
      .exec(`CREATE TRIGGER fail_undo_cleanup BEFORE DELETE ON partial_recovery
      BEGIN SELECT RAISE(ABORT, '復旧記録を削除できない'); END;`);
    await expect(app.api.partialUndo(id, record.key)).resolves.toEqual({
      status: "recovery-pending",
    });
    app.store.db.exec("DROP TRIGGER fail_undo_cleanup");
    writeFileSync(file, "外部で追加した本文\n");
    git(cwd, "add", "--", path);
    await expect(app.api.partialUndo(id, record.key)).rejects.toThrow(
      errorWithMessage("変わりました"),
    );
    expect(readFileSync(file, "utf8")).toBe("外部で追加した本文\n");
    expect(git(cwd, "show", ":" + path)).toBe("外部で追加した本文\n");
    expect(app.api.partialLast(id)).toEqual(record);
  },
);

test.for(["stage", "discard"] as const)(
  "%s の復元後に利用者が同じ変更をもう一度加えた場合、残った記録でその変更を取り消さない",
  async (action, context) => {
    const { app, id, cwd, file, path, git } = await fixture(context);
    const original = "base\n";
    const changed = "編集した本文\n";
    writeFileSync(file, changed);
    const { rev } = await app.api.inspect(id);
    const { token } = await app.api.partialPreview(id, path, rev);
    await app.api.partialApply(id, path, rev, token, 0, action);
    const record = app.api.partialLast(id);
    if (!record) throw Error("元に戻す操作を取得できません。");
    app.store.db
      .exec(`CREATE TRIGGER fail_undo_cleanup BEFORE DELETE ON partial_recovery
      BEGIN SELECT RAISE(ABORT, '復旧記録を削除できない'); END;`);
    await expect(app.api.partialUndo(id, record.key)).resolves.toEqual({
      status: "recovery-pending",
    });
    expect(git(cwd, "show", ":" + path)).toBe(original);
    expect(readFileSync(file, "utf8")).toBe(changed);
    app.store.db.exec("DROP TRIGGER fail_undo_cleanup");
    if (action === "stage") git(cwd, "add", "--", path);
    else writeFileSync(file, original);
    const indexBeforeRetry = git(cwd, "show", ":" + path);
    const workBeforeRetry = readFileSync(file, "utf8");
    await expect(app.api.partialUndo(id, record.key)).rejects.toThrow(
      errorWithMessage("変わりました"),
    );
    expect(git(cwd, "show", ":" + path)).toBe(indexBeforeRetry);
    expect(readFileSync(file, "utf8")).toBe(workBeforeRetry);
    expect(app.api.partialLast(id)).toEqual(record);
  },
);

test("復元の意図を保存できない間は index を変更せず、保存が戻れば元に戻せる", async (context) => {
  const { app, id, cwd, file, path, git } = await fixture(context);
  const changed = "編集中の本文\n";
  writeFileSync(file, changed);
  const { rev } = await app.api.inspect(id);
  const { token } = await app.api.partialPreview(id, path, rev);
  await app.api.partialApply(id, path, rev, token, 0, "stage");
  const record = app.api.partialLast(id);
  if (!record) throw Error("元に戻す操作を取得できません。");
  app.store.db
    .exec(`CREATE TRIGGER fail_undo_intent BEFORE UPDATE ON partial_recovery
    BEGIN SELECT RAISE(ABORT, '復元の意図を書き込めない'); END;`);
  await expect(app.api.partialUndo(id, record.key)).rejects.toThrow(
    errorWithMessage("復元の意図を書き込めない"),
  );
  expect(git(cwd, "show", ":" + path)).toBe(changed);
  expect(readFileSync(file, "utf8")).toBe(changed);
  expect(app.api.partialLast(id)).toEqual(record);
  app.store.db.exec("DROP TRIGGER fail_undo_intent");
  await app.api.partialUndo(id, record.key);
  expect(git(cwd, "show", ":" + path)).toBe("base\n");
  expect(readFileSync(file, "utf8")).toBe(changed);
  expect(app.api.partialLast(id)).toBeUndefined();
});

test("復元の意図を保存した直後に index の置き換えが失敗しても、同じ index なら再試行できる", async (context) => {
  const { app, id, cwd, file, path, git } = await fixture(context);
  const changed = "作業中の変更\n";
  writeFileSync(file, changed);
  const { rev } = await app.api.inspect(id);
  const { token } = await app.api.partialPreview(id, path, rev);
  await app.api.partialApply(id, path, rev, token, 0, "stage");
  const record = app.api.partialLast(id);
  if (!record) throw Error("元に戻す操作を取得できません。");
  const index = git(
    cwd,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  ).trim();
  const originalIndex = readFileSync(index);
  const { default: fs } = await import("node:fs");
  const rename = fs.renameSync;
  const fault = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    if (to === index) throw Error("index の置き換えに失敗");
    rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    await expect(app.api.partialUndo(id, record.key)).rejects.toThrow(
      errorWithMessage("index の置き換えに失敗"),
    );
  } finally {
    fault.mockRestore();
    syncBuiltinESMExports();
  }
  expect(readFileSync(index)).toEqual(originalIndex);
  expect(app.api.partialLast(id)).toEqual(record);
  await app.api.partialUndo(id, record.key);
  expect(git(cwd, "show", ":" + path)).toBe("base\n");
  expect(readFileSync(file, "utf8")).toBe(changed);
  expect(app.api.partialLast(id)).toBeUndefined();
});

test.skipIf(process.platform !== "linux").for(["stage", "discard"] as const)(
  "%s の復元後に同期が失敗し、再試行中にアーカイブしても、再開まで復旧記録を残す",
  async (action, context) => {
    const { app, id, cwd, file, path, git } = await fixture(context);
    const changed = "編集した本文\n";
    writeFileSync(file, changed);
    const { rev } = await app.api.inspect(id);
    const { token } = await app.api.partialPreview(id, path, rev);
    await app.api.partialApply(id, path, rev, token, 0, action);
    const record = app.api.partialLast(id);
    if (!record) throw Error("元に戻す操作を取得できません。");
    const index = git(
      cwd,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index",
    ).trim();
    const directory = action === "stage" ? dirname(index) : cwd;
    const handle = await open(directory, "r");
    const directoryIdentity = await handle.stat();
    const prototype: FileHandle = Object.getPrototypeOf(handle);
    await handle.close();
    const sync = prototype.sync;
    let archiveDuringSync = false;
    const fault = vi
      .spyOn(prototype, "sync")
      .mockImplementation(async function (this: FileHandle) {
        const stat = await this.stat();
        if (
          stat.dev === directoryIdentity.dev &&
          stat.ino === directoryIdentity.ino
        ) {
          if (!archiveDuringSync)
            throw Object.assign(Error("同期の障害注入"), { code: "EIO" });
          app.api.archive(id, true);
        }
        await sync.call(this);
      });
    try {
      await expect(app.api.partialUndo(id, record.key)).rejects.toThrow(
        errorWithMessage(/永続化.*EIO/),
      );
      expect(git(cwd, "show", ":" + path)).toBe("base\n");
      expect(readFileSync(file, "utf8")).toBe(changed);
      await expect(app.api.partialUndo(id, record.key)).rejects.toThrow(
        errorWithMessage(/永続化.*EIO/),
      );
      expect(app.api.partialLast(id)).toEqual(record);
      archiveDuringSync = true;
      await expect(app.api.partialUndo(id, record.key)).rejects.toThrow(
        errorWithMessage(/アーカイブ/),
      );
      expect(app.api.partialLast(id)).toEqual(record);
    } finally {
      fault.mockRestore();
    }
    app.api.archive(id, false);
    await app.api.partialUndo(id, record.key);
    expect(app.api.partialLast(id)).toBeUndefined();
    expect(git(cwd, "show", ":" + path)).toBe("base\n");
    expect(readFileSync(file, "utf8")).toBe(changed);
  },
);
