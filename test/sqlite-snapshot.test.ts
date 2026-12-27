import { errorWithMessage } from "./errorWithMessage.ts";
import { execFileSync } from "node:child_process";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { assert, expect, it, vi, type TestContext } from "vitest";
import * as checkedFiles from "../src/modules/git/files.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

async function checkout({ onTestFinished }: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "grove-sqlite-snapshot-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  const service = new Service(join(root, "sessions.db"), () => {});
  onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    rmSync(root, { force: true, recursive: true });
  });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, "tracked.txt"), "元の版\n");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  const session = await service.api.create(repo, "確認");
  return { api: service.api, session, root };
}

function createDatabase(file: string) {
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE data (value INTEGER); INSERT INTO data VALUES (42)");
  db.close();
}

it("作業ツリーの静止コピーを元ファイルに触れず読み取る", async (context) => {
  const { api, session } = await checkout(context);
  const path = "data.sqlite";
  const file = join(session.cwd, path);
  createDatabase(file);
  const original = readFileSync(file);
  const files = readdirSync(session.cwd);
  expect(api).toHaveProperty("sqliteSnapshot");
  const result = await api.sqliteSnapshot(session.id, path);
  assert(result.kind === "sqlite");
  expect(Buffer.from(result.bytes)).toEqual(original);
  expect(readdirSync(session.cwd)).toEqual(files);
  expect(readFileSync(file)).toEqual(original);
});

it("補助ファイルやWALのヘッダーがあるとコピーを返さない", async (context) => {
  const { api, session } = await checkout(context);
  const path = "active.sqlite";
  const file = join(session.cwd, path);
  createDatabase(file);
  const original = readFileSync(file);
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    const sidecar = file + suffix;
    symlinkSync("missing", sidecar);
    expect((await api.sqliteSnapshot(session.id, path)).kind).toBe("unsafe");
    expect(readFileSync(file)).toEqual(original);
    rmSync(sidecar);
  }
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA journal_mode = WAL; INSERT INTO data VALUES (99);");
    expect(readdirSync(session.cwd)).toContain("active.sqlite-wal");
    expect((await api.sqliteSnapshot(session.id, path)).kind).toBe("unsafe");
    db.prepare("VACUUM INTO ?").run(join(session.cwd, "copy.sqlite"));
    expect((await api.sqliteSnapshot(session.id, "copy.sqlite")).kind).toBe(
      "sqlite",
    );
  } finally {
    db.close();
  }
  expect(readdirSync(session.cwd)).not.toContain("active.sqlite-wal");
  expect((await api.sqliteSnapshot(session.id, path)).kind).toBe("unsafe");
});

it("リンク・ツリー外・容量超過を拒否してテキストの同名拡張子は従来どおり開く", async (context) => {
  const { api, session, root } = await checkout(context);
  const file = join(root, "external.sqlite");
  createDatabase(file);
  symlinkSync(file, join(session.cwd, "symlink.sqlite"));
  linkSync(file, join(session.cwd, "hardlink.sqlite"));
  symlinkSync(root, join(session.cwd, "outside-dir"));
  writeFileSync(
    join(session.cwd, "large.sqlite"),
    Buffer.alloc(8 * 1024 * 1024 + 1),
  );
  for (const path of [
    "symlink.sqlite",
    "hardlink.sqlite",
    "outside-dir/external.sqlite",
  ]) {
    await expect(api.sqliteSnapshot(session.id, path)).rejects.toThrow(
      errorWithMessage("作業ツリー内の通常ファイル"),
    );
  }
  await expect(
    api.sqliteSnapshot(session.id, "../external.sqlite"),
  ).rejects.toThrow(errorWithMessage("作業ツリー内の相対パス"));
  await expect(api.sqliteSnapshot(session.id, "large.sqlite")).rejects.toThrow(
    errorWithMessage("8 MiB"),
  );
  writeFileSync(join(session.cwd, "notes.db"), "手順\n");
  expect(await api.sqliteSnapshot(session.id, "notes.db")).toEqual({
    kind: "text",
    text: "手順\n",
  });
  const incomplete = readFileSync(file).subarray(0, 4_096);
  writeFileSync(join(session.cwd, "missing-page.sqlite"), incomplete);
  expect(
    (await api.sqliteSnapshot(session.id, "missing-page.sqlite")).kind,
  ).toBe("invalid");
  const corrupt = readFileSync(file);
  corrupt[16] = 3;
  writeFileSync(join(session.cwd, "corrupt.sqlite"), corrupt);
  expect((await api.sqliteSnapshot(session.id, "corrupt.sqlite")).kind).toBe(
    "invalid",
  );
  writeFileSync(join(session.cwd, "truncated.sqlite"), corrupt.subarray(0, 20));
  expect((await api.sqliteSnapshot(session.id, "truncated.sqlite")).kind).toBe(
    "invalid",
  );
});

it("読み取り後に元ファイルが差し替わると古いコピーを表示しない", async (context) => {
  const { api, session } = await checkout(context);
  const path = "data.sqlite";
  const file = join(session.cwd, path);
  const replacement = join(session.cwd, "replacement.sqlite");
  createDatabase(file);
  createDatabase(replacement);
  const readCheckedBytes = checkedFiles.readCheckedBytes;
  const read = vi
    .spyOn(checkedFiles, "readCheckedBytes")
    .mockImplementationOnce(async (checkedFile) => {
      const bytes = await readCheckedBytes(checkedFile);
      renameSync(replacement, file);
      return bytes;
    });
  try {
    expect((await api.sqliteSnapshot(session.id, path)).kind).toBe("changed");
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    read.mockRestore();
  }
});

it("補助ファイル名だけが長すぎるときもSQLiteと通常のテキストを開く", async (context) => {
  const { api, session } = await checkout(context);
  const path = "表".repeat(83) + ".db";
  const original = join(session.cwd, "source.db");
  const target = join(session.cwd, path);
  createDatabase(original);
  renameSync(original, target);
  expect((await api.sqliteSnapshot(session.id, path)).kind).toBe("sqlite");
  writeFileSync(target, "通常のテキスト");
  expect(await api.sqliteSnapshot(session.id, path)).toEqual({
    kind: "text",
    text: "通常のテキスト",
  });
});

it("比較で指定した作業ツリー内の両方の静止コピーを読み取る", async (context) => {
  const { api, session } = await checkout(context);
  const before = join(session.cwd, "before.sqlite");
  const after = join(session.cwd, "after.sqlite");
  createDatabase(before);
  createDatabase(after);
  const database = new DatabaseSync(after);
  database.exec("CREATE VIEW selected_data AS SELECT value FROM data");
  database.close();

  const result = await api.sqliteSnapshotPair(
    session.id,
    "before.sqlite",
    "after.sqlite",
  );
  expect(result).toEqual({
    kind: "sqlite",
    before: Uint8Array.from(readFileSync(before)).buffer,
    after: Uint8Array.from(readFileSync(after)).buffer,
  });
});

it.for(["before", "after"] as const)(
  "両方が同じディレクトリーでも差し替わった %s ファイルだけを開き直すように案内する",
  async (side, context) => {
    const { api, session } = await checkout(context);
    const before = join(session.cwd, "before.sqlite");
    const after = join(session.cwd, "after.sqlite");
    const replacement = join(session.cwd, "replacement.sqlite");
    createDatabase(before);
    createDatabase(after);
    createDatabase(replacement);

    const readCheckedBytes = checkedFiles.readCheckedBytes;
    const read = vi
      .spyOn(checkedFiles, "readCheckedBytes")
      .mockImplementation(async (checkedFile) => {
        const bytes = await readCheckedBytes(checkedFile);
        if (checkedFile.file === after)
          renameSync(replacement, side === "before" ? before : after);
        return bytes;
      });
    try {
      expect(
        await api.sqliteSnapshotPair(
          session.id,
          "before.sqlite",
          "after.sqlite",
        ),
      ).toEqual({ kind: "changed", side });
    } finally {
      read.mockRestore();
    }
  },
);

it("比較先のファイル容量超過と通常ファイル以外を区別する", async (context) => {
  const { api, session, root } = await checkout(context);
  createDatabase(join(session.cwd, "before.sqlite"));
  const outside = join(root, "external.sqlite");
  createDatabase(outside);
  symlinkSync(outside, join(session.cwd, "link.sqlite"));
  writeFileSync(
    join(session.cwd, "large.sqlite"),
    Buffer.alloc(8 * 1024 * 1024 + 1),
  );
  expect(
    await api.sqliteSnapshotPair(session.id, "before.sqlite", "large.sqlite"),
  ).toEqual({ kind: "fileLimit", side: "after" });
  expect(
    await api.sqliteSnapshotPair(session.id, "large.sqlite", "before.sqlite"),
  ).toEqual({ kind: "fileLimit", side: "before" });
  expect(
    await api.sqliteSnapshotPair(session.id, "before.sqlite", "link.sqlite"),
  ).toEqual({ kind: "unreadable", side: "after" });
});

it("64 KiB ページで作られた SQLite の静止コピーもバイトを変えずに取得する", async (context) => {
  const { api, session } = await checkout(context);
  const path = "wide-page.sqlite";
  const file = join(session.cwd, path);
  {
    using database = new DatabaseSync(file);
    database.exec(
      "PRAGMA page_size=65536; CREATE TABLE data (value TEXT); INSERT INTO data VALUES ('照合');",
    );
    expect(database.prepare("PRAGMA page_size").get()).toEqual({
      page_size: 65536,
    });
  }
  const result = await api.sqliteSnapshot(session.id, path);
  assert(result.kind === "sqlite");
  expect(Buffer.from(result.bytes)).toEqual(readFileSync(file));
});

it.for(["before", "after"] as const)(
  "比較対象の %s が通常のテキストやバイナリーの場合は位置を示して比較を止める",
  async (side, context) => {
    const { api, session } = await checkout(context);
    const other = side === "before" ? "after" : "before";
    createDatabase(join(session.cwd, `${other}.sqlite`));
    const path = `${side}.sqlite`;
    for (const contents of ["SQLite 作業メモ", Buffer.from([0, 255, 12])]) {
      writeFileSync(join(session.cwd, path), contents);
      expect(
        await api.sqliteSnapshotPair(
          session.id,
          "before.sqlite",
          "after.sqlite",
        ),
      ).toEqual({
        kind: "invalid",
        side,
      });
    }
    expect(await api.sqliteSnapshot(session.id, path)).toEqual({
      kind: "invalid",
    });
  },
);

it.for(["before", "after"] as const)(
  "比較対象の %s にロールバックジャーナルがある場合は位置を示して静止コピーを求める",
  async (side, context) => {
    const { api, session } = await checkout(context);
    const before = join(session.cwd, "before.sqlite");
    const after = join(session.cwd, "after.sqlite");
    createDatabase(before);
    createDatabase(after);
    using database = new DatabaseSync(side === "before" ? before : after);
    database.exec(
      "PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE; INSERT INTO data VALUES (99)",
    );
    expect(readdirSync(session.cwd)).toContain(`${side}.sqlite-journal`);
    expect(
      await api.sqliteSnapshotPair(session.id, "before.sqlite", "after.sqlite"),
    ).toEqual({ kind: "unsafe", side });
    database.exec("ROLLBACK");
    expect(
      await api.sqliteSnapshotPair(session.id, "before.sqlite", "after.sqlite"),
    ).toEqual({
      kind: "sqlite",
      before: Uint8Array.from(readFileSync(before)).buffer,
      after: Uint8Array.from(readFileSync(after)).buffer,
    });
  },
);

it("比較先の読み取り中に同じディレクトリーでジャーナルが作成されて消えたら両方を開き直す", async (context) => {
  const { api, session } = await checkout(context);
  const before = join(session.cwd, "before.sqlite");
  const after = join(session.cwd, "after.sqlite");
  createDatabase(before);
  createDatabase(after);
  const readCheckedBytes = checkedFiles.readCheckedBytes;
  const read = vi
    .spyOn(checkedFiles, "readCheckedBytes")
    .mockImplementation(async (checkedFile) => {
      const bytes = await readCheckedBytes(checkedFile);
      if (checkedFile.file === after) {
        using database = new DatabaseSync(before);
        database.exec(
          "PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE; INSERT INTO data VALUES (99); ROLLBACK",
        );
      }
      return bytes;
    });
  try {
    expect(
      await api.sqliteSnapshotPair(session.id, "before.sqlite", "after.sqlite"),
    ).toEqual({ kind: "changed", side: "both" });
  } finally {
    read.mockRestore();
  }
});
