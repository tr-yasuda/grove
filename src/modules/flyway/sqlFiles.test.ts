import {
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { mkdirSync, renameSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { flywaySqlFile } from "./sqlFiles.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof fsPromises>();
  return {
    ...real,
    open: vi.fn(real.open),
    opendir: vi.fn(real.opendir),
    lstat: vi.fn(real.lstat),
  };
});

const request = {
  kind: "versioned" as const,
  folder: "db",
  version: "2",
  description: "order date",
};

async function migrationFolder(
  onTestFinished: (cleanup: () => Promise<void>) => void,
) {
  const cwd = await realpath(
    await mkdtemp(join(tmpdir(), "grove-flyway-test-")),
  );
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  const folder = join(cwd, request.folder);
  await mkdir(folder);
  return { cwd, folder };
}

test("保存先の下に同じ数値のバージョンがある場合は別の SQL 名でも拒否する", async ({
  onTestFinished,
}) => {
  const { cwd, folder } = await migrationFolder(onTestFinished);
  await mkdir(join(folder, "released"));
  const existing = "V0002_000__old.sql";
  await writeFile(join(folder, "released", existing), "SELECT 1;");

  await expect(flywaySqlFile(cwd, request)).resolves.toEqual({
    status: "duplicate",
    path: `db/released/${existing}`,
  });
  expect(await readdir(folder)).toEqual(["released"]);
  expect(await readFile(join(folder, "released", existing), "utf8")).toBe(
    "SELECT 1;",
  );
});

test("反復型では説明の空白とアンダースコアを同じ名前とみなす", async ({
  onTestFinished,
}) => {
  const { cwd, folder } = await migrationFolder(onTestFinished);
  const existing = "R__order totals.SQL";
  await writeFile(join(folder, existing), "SELECT 1;");
  const repeatable = {
    kind: "repeatable" as const,
    folder: "db",
    description: "order totals",
  };

  await expect(flywaySqlFile(cwd, repeatable)).resolves.toEqual({
    status: "duplicate",
    path: `db/${existing}`,
  });
  const other = { ...repeatable, description: "latest orders" };
  const preview = await flywaySqlFile(cwd, other);
  expect(preview).toMatchObject({
    status: "ready",
    path: "db/R__latest_orders.sql",
  });
  if (preview.status !== "ready")
    throw new Error("保存先を確認できませんでした。");
  await expect(
    flywaySqlFile(cwd, other, {
      directory: preview.directory,
      writable: () => true,
    }),
  ).resolves.toEqual({ status: "created", path: preview.path });
  expect(await readFile(join(cwd, preview.path), "utf8")).toBe("");
  expect(await readFile(join(folder, existing), "utf8")).toBe("SELECT 1;");
});

test("SQL コールバックはイベントに説明を付けない名前でも作れる", async ({
  onTestFinished,
}) => {
  const { cwd, folder } = await migrationFolder(onTestFinished);
  const callback = {
    kind: "callback" as const,
    folder: "db",
    event: "beforeMigrate",
    description: "",
  };
  const preview = await flywaySqlFile(cwd, callback);
  expect(preview).toMatchObject({
    status: "ready",
    path: "db/beforeMigrate.sql",
  });
  if (preview.status !== "ready")
    throw new Error("保存先を確認できませんでした。");
  await expect(
    flywaySqlFile(cwd, callback, {
      directory: preview.directory,
      writable: () => true,
    }),
  ).resolves.toEqual({ status: "created", path: preview.path });
  expect(await readdir(folder)).toEqual(["beforeMigrate.sql"]);
});

test("指定した命名規則で全拡張子の既存版を確認し、先頭の拡張子で作る", async ({
  onTestFinished,
}) => {
  const { cwd, folder } = await migrationFolder(onTestFinished);
  const existing = "MOVE-02_0--posted.SQL";
  await writeFile(join(folder, existing), "SELECT 1;");
  const custom = {
    ...request,
    naming: { prefix: "MOVE-", separator: "--", suffixes: [".ddl", ".sql"] },
  };
  await expect(flywaySqlFile(cwd, custom)).resolves.toEqual({
    status: "duplicate",
    path: `db/${existing}`,
  });
  await expect(
    flywaySqlFile(cwd, { ...custom, version: "2.1" }),
  ).resolves.toMatchObject({
    status: "ready",
    path: "db/MOVE-2.1--order_date.ddl",
  });
});

test("作成中に保存先が移動した場合は存在を確認できたと扱わない", async ({
  onTestFinished,
}) => {
  const { cwd, folder } = await migrationFolder(onTestFinished);
  const preview = await flywaySqlFile(cwd, request);
  if (preview.status !== "ready")
    throw new Error("保存先を確認できませんでした。");
  const moved = join(cwd, "moved");
  const real = await vi.importActual<typeof fsPromises>("node:fs/promises");
  const open = vi
    .mocked(fsPromises.open)
    .mockImplementation(async (...args) => {
      const handle = await real.open(...args);
      if (String(args[0]).endsWith("/V2__order_date.sql")) {
        await rename(folder, moved);
        await mkdir(folder);
      }
      return handle;
    });
  onTestFinished(async () => {
    open.mockReset();
  });

  await expect(
    flywaySqlFile(cwd, request, {
      directory: preview.directory,
      writable: () => true,
    }),
  ).resolves.toEqual({
    status: "uncertain",
    path: preview.path,
  });
  expect(await readdir(folder)).toEqual([]);
  expect(await readFile(join(moved, "V2__order_date.sql"), "utf8")).toBe("");
});

test("広いフォルダーは保存先を確認済みとせず範囲を狭めるよう案内する", async ({
  onTestFinished,
}) => {
  const { cwd, folder } = await migrationFolder(onTestFinished);
  for (let index = 0; index < 513; index++)
    await mkdir(join(folder, `package-${index}`));
  await expect(flywaySqlFile(cwd, request)).resolves.toEqual({
    status: "tooBroad",
  });
  expect(await readdir(folder)).toHaveLength(513);
});

test("作成時の重複探索中に確認済みのフォルダーへ別表記の版が増えたら書き込まない", async ({
  onTestFinished,
}) => {
  const { cwd, folder } = await migrationFolder(onTestFinished);
  const child = join(folder, "released");
  await mkdir(child);
  const preview = await flywaySqlFile(cwd, request);
  if (preview.status !== "ready")
    throw new Error("保存先を確認できませんでした。");
  const real = await vi.importActual<typeof fsPromises>("node:fs/promises");
  const existing = "V02_0__other.sql";
  const opendir = vi
    .mocked(fsPromises.opendir)
    .mockImplementation(async (...args) => {
      const directory = await real.opendir(...args);
      if ((await realpath(String(args[0]))) === child)
        await writeFile(join(folder, existing), "SELECT 1;");
      return directory;
    });
  onTestFinished(async () => {
    opendir.mockReset();
  });

  await expect(
    flywaySqlFile(cwd, request, {
      directory: preview.directory,
      writable: () => true,
    }),
  ).resolves.toEqual({ status: "folderChanged" });
  expect((await readdir(folder)).sort()).toEqual([existing, "released"].sort());
  expect(await readFile(join(folder, existing), "utf8")).toBe("SELECT 1;");
});

test("公式イベント一覧にない表記を SQL コールバックとして受理しない", async ({
  onTestFinished,
}) => {
  const { cwd, folder } = await migrationFolder(onTestFinished);
  const callback = {
    kind: "callback" as const,
    folder: "db",
    event: "beforeMirgate",
    description: "",
  };
  await expect(flywaySqlFile(cwd, callback)).resolves.toEqual({
    status: "invalid",
  });
  expect(await readdir(folder)).toEqual([]);
});

test("配下にリンクがある場合は未確認の版がないと扱わない", async ({
  onTestFinished,
}) => {
  const { cwd, folder } = await migrationFolder(onTestFinished);
  const shared = join(cwd, "shared");
  await mkdir(shared);
  await writeFile(join(shared, "V02__existing.sql"), "SELECT 2;");
  await symlink(shared, join(folder, "shared"));

  await expect(flywaySqlFile(cwd, request)).resolves.toEqual({
    status: "linked",
    path: "db/shared",
  });
  expect(await readdir(folder)).toEqual(["shared"]);
  expect(await readFile(join(shared, "V02__existing.sql"), "utf8")).toBe(
    "SELECT 2;",
  );
});

test.each([
  { name: "V2.sql", sql: request },
  {
    name: "beforeMigrate__.sql",
    sql: {
      kind: "callback" as const,
      folder: "db",
      event: "beforeMigrate",
      description: "",
    },
  },
  {
    name: "beforeMigrate__set application name.sql",
    sql: {
      kind: "callback" as const,
      folder: "db",
      event: "beforeMigrate",
      description: "set application name",
    },
  },
])(
  "Flyway が同じスクリプトとして扱う名前を拒否する ($name)",
  async ({ name, sql }) => {
    const { cwd, folder } = await migrationFolder(onTestFinished);
    await writeFile(join(folder, name), "SELECT 2;");
    await expect(flywaySqlFile(cwd, sql)).resolves.toEqual({
      status: "duplicate",
      path: `db/${name}`,
    });
    expect(await readdir(folder)).toEqual([name]);
  },
);

test("排他作成の直前に別名の同じ版が追加されたら両方のパスを通知する", async ({
  onTestFinished,
}) => {
  const { cwd, folder } = await migrationFolder(onTestFinished);
  const preview = await flywaySqlFile(cwd, request);
  if (preview.status !== "ready")
    throw new Error("保存先を確認できませんでした。");
  const real = await vi.importActual<typeof fsPromises>("node:fs/promises");
  const existing = "V02__competing.sql";
  const open = vi
    .mocked(fsPromises.open)
    .mockImplementation(async (...args) => {
      if (String(args[0]).endsWith("/V2__order_date.sql"))
        await writeFile(join(folder, existing), "SELECT 2;");
      return real.open(...args);
    });
  onTestFinished(async () => {
    open.mockReset();
  });

  await expect(
    flywaySqlFile(cwd, request, {
      directory: preview.directory,
      writable: () => true,
    }),
  ).resolves.toEqual({
    status: "createdWithConflict",
    path: preview.path,
    conflict: `db/${existing}`,
  });
  expect(await readFile(join(cwd, preview.path), "utf8")).toBe("");
  expect(await readFile(join(folder, existing), "utf8")).toBe("SELECT 2;");
});

test("排他作成と競合して同名ファイルが置かれた場合は内容を保つ", async ({
  onTestFinished,
}) => {
  const { cwd, folder } = await migrationFolder(onTestFinished);
  const preview = await flywaySqlFile(cwd, request);
  if (preview.status !== "ready")
    throw new Error("保存先を確認できませんでした。");
  const real = await vi.importActual<typeof fsPromises>("node:fs/promises");
  const open = vi
    .mocked(fsPromises.open)
    .mockImplementation(async (...args) => {
      if (String(args[0]).endsWith("/V2__order_date.sql"))
        await writeFile(join(cwd, preview.path), "SELECT 2;");
      return real.open(...args);
    });
  onTestFinished(async () => {
    open.mockReset();
  });
  await expect(
    flywaySqlFile(cwd, request, {
      directory: preview.directory,
      writable: () => true,
    }),
  ).resolves.toEqual({ status: "duplicate", path: preview.path });
  expect(await readFile(join(folder, "V2__order_date.sql"), "utf8")).toBe(
    "SELECT 2;",
  );
});

test("作業ツリーのルートを確認する時点で同名ファイルがあれば上書きしない", async ({
  onTestFinished,
}) => {
  const { cwd } = await migrationFolder(onTestFinished);
  await writeFile(join(cwd, "V2__order_date.sql"), "SELECT 2;");
  await expect(
    flywaySqlFile(cwd, { ...request, folder: "." }),
  ).resolves.toEqual({
    status: "duplicate",
    path: "V2__order_date.sql",
  });
  expect(await readFile(join(cwd, "V2__order_date.sql"), "utf8")).toBe(
    "SELECT 2;",
  );
});

test("保存先確認後にフォルダーを別の実体に差し替えると作成しない", async ({
  onTestFinished,
}) => {
  const { cwd, folder } = await migrationFolder(onTestFinished);
  const preview = await flywaySqlFile(cwd, request);
  if (preview.status !== "ready")
    throw new Error("保存先を確認できませんでした。");
  await rename(folder, join(cwd, "old"));
  await mkdir(folder);
  await expect(
    flywaySqlFile(cwd, request, {
      directory: preview.directory,
      writable: () => true,
    }),
  ).resolves.toEqual({ status: "folderChanged" });
  expect(await readdir(folder)).toEqual([]);
  expect(await readdir(join(cwd, "old"))).toEqual([]);
});

test("重複確認後に保存先が移動した場合は旧フォルダーにも作成しない", async ({
  onTestFinished,
}) => {
  const { cwd, folder } = await migrationFolder(onTestFinished);
  const preview = await flywaySqlFile(cwd, request);
  if (preview.status !== "ready")
    throw new Error("保存先を確認できませんでした。");
  const moved = join(cwd, "moved");
  await expect(
    flywaySqlFile(cwd, request, {
      directory: preview.directory,
      writable: () => {
        renameSync(folder, moved);
        mkdirSync(folder);
        return true;
      },
    }),
  ).resolves.toEqual({ status: "folderChanged" });
  expect(await readdir(folder)).toEqual([]);
  expect(await readdir(moved)).toEqual([]);
});

test("保存先として物理フォルダーの代わりにリンクやファイルを指定できない", async ({
  onTestFinished,
}) => {
  const { cwd, folder } = await migrationFolder(onTestFinished);
  await writeFile(join(cwd, "path.sql"), "SELECT 1;");
  await symlink(folder, join(cwd, "linked"));
  await expect(
    flywaySqlFile(cwd, { ...request, folder: "path.sql" }),
  ).rejects.toBeInstanceOf(Error);
  await expect(
    flywaySqlFile(cwd, { ...request, folder: "linked" }),
  ).rejects.toBeInstanceOf(Error);
  expect(await readdir(folder)).toEqual([]);
});

test("作成直後に別のツールが SQL を削除したら成功を表示しない", async ({
  onTestFinished,
}) => {
  const { cwd, folder } = await migrationFolder(onTestFinished);
  const preview = await flywaySqlFile(cwd, request);
  if (preview.status !== "ready")
    throw new Error("保存先を確認できませんでした。");
  const real = await vi.importActual<typeof fsPromises>("node:fs/promises");
  const open = vi
    .mocked(fsPromises.open)
    .mockImplementation(async (...args) => {
      const handle = await real.open(...args);
      if (String(args[0]).endsWith("/V2__order_date.sql"))
        await unlink(join(cwd, preview.path));
      return handle;
    });
  onTestFinished(async () => {
    open.mockReset();
  });
  await expect(
    flywaySqlFile(cwd, request, {
      directory: preview.directory,
      writable: () => true,
    }),
  ).resolves.toEqual({ status: "uncertain", path: preview.path });
  expect(await readdir(folder)).toEqual([]);
});

test("保存先を再照合している間にセッションが書き込み不可になると作成しない", async ({
  onTestFinished,
}) => {
  const { cwd, folder } = await migrationFolder(onTestFinished);
  const preview = await flywaySqlFile(cwd, request);
  if (preview.status !== "ready")
    throw new Error("保存先を確認できませんでした。");
  let checked = false;
  let archived = false;
  const real = await vi.importActual<typeof fsPromises>("node:fs/promises");
  const lstat = vi
    .mocked(fsPromises.lstat)
    .mockImplementation(async (...args) => {
      const result = await real.lstat(...args);
      if (checked && args[0] === folder) archived = true;
      return result;
    });
  onTestFinished(async () => {
    lstat.mockReset();
  });
  await expect(
    flywaySqlFile(cwd, request, {
      directory: preview.directory,
      writable: () => {
        checked = true;
        return !archived;
      },
    }),
  ).resolves.toEqual({ status: "unavailable" });
  expect(archived).toBe(true);
  expect(await readdir(folder)).toEqual([]);
});

test("作成後の探索中に SQL が別ファイルへ差し替わった場合は成功を表示しない", async ({
  onTestFinished,
}) => {
  const { cwd, folder } = await migrationFolder(onTestFinished);
  const preview = await flywaySqlFile(cwd, request);
  if (preview.status !== "ready")
    throw new Error("保存先を確認できませんでした。");
  const real = await vi.importActual<typeof fsPromises>("node:fs/promises");
  let scans = 0;
  const opendir = vi
    .mocked(fsPromises.opendir)
    .mockImplementation(async (...args) => {
      if (++scans === 2) {
        await rename(join(cwd, preview.path), join(folder, "previous.sql"));
        await writeFile(join(cwd, preview.path), "SELECT 9;");
      }
      return real.opendir(...args);
    });
  onTestFinished(async () => {
    opendir.mockReset();
  });
  await expect(
    flywaySqlFile(cwd, request, {
      directory: preview.directory,
      writable: () => true,
    }),
  ).resolves.toEqual({ status: "uncertain", path: preview.path });
  expect(await readFile(join(cwd, preview.path), "utf8")).toBe("SELECT 9;");
  expect(await readFile(join(folder, "previous.sql"), "utf8")).toBe("");
});

test("作成後だけフォルダーを読み取れなくなっても作成済みの SQL は削除しない", async ({
  onTestFinished,
}) => {
  const { cwd } = await migrationFolder(onTestFinished);
  const preview = await flywaySqlFile(cwd, request);
  if (preview.status !== "ready")
    throw new Error("保存先を確認できませんでした。");
  const real = await vi.importActual<typeof fsPromises>("node:fs/promises");
  let scans = 0;
  const opendir = vi
    .mocked(fsPromises.opendir)
    .mockImplementation(async (...args) => {
      if (++scans === 2) throw new Error("EACCES");
      return real.opendir(...args);
    });
  onTestFinished(async () => {
    opendir.mockReset();
  });
  await expect(
    flywaySqlFile(cwd, request, {
      directory: preview.directory,
      writable: () => true,
    }),
  ).resolves.toEqual({ status: "uncertain", path: preview.path });
  expect(await readFile(join(cwd, preview.path), "utf8")).toBe("");
});
