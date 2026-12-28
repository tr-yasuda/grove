import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const migration = {
  kind: "versioned",
  folder: "migration",
  version: "2",
  description: "orders",
};

async function worktrees(
  onTestFinished: (cleanup: () => Promise<void>) => void,
) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-flyway-service-"));
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  });
  const repo = join(scratch, "repo");
  await mkdir(join(repo, migration.folder), { recursive: true });
  await writeFile(join(repo, migration.folder, "V1__initial.sql"), "SELECT 1;");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-qb", "main", "--template=");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "初期状態");
  const writer = await service.api.create(repo, "作成先");
  const other = await service.api.create(repo, "別のセッション");
  const handlers = {
    ...service.api,
    flushDraftStorage: () => {},
    reloadRenderer: async () => {},
    setDialogLanguage: () => {},
    pluginCatalog: async () => "",
    choose: async () => undefined,
    terminal: async () => {},
    input: () => {},
    terminalDrained: () => {},
  };
  const invoke = async (method: string, ...args: unknown[]) =>
    dispatchDesktopRequest(handlers, method, args);
  return { service, writer, other, repo, invoke };
}

test("保存先確認を別セッションで使えず、同じ確認で同時に依頼しても作成は一度だけ", async ({
  onTestFinished,
}) => {
  const { writer, other, repo, invoke } = await worktrees(onTestFinished);
  const preview: unknown = await invoke(
    "previewFlywaySql",
    writer.id,
    migration,
  );
  expect(preview).toMatchObject({
    status: "ready",
    path: "migration/V2__orders.sql",
    confirmation: expect.any(String),
  });
  if (!preview || typeof preview !== "object" || !("confirmation" in preview))
    throw new Error("保存先の確認が得られませんでした。");
  const { confirmation } = preview;
  await expect(
    invoke("createFlywaySql", other.id, confirmation),
  ).resolves.toEqual({ status: "expired" });
  const created = { status: "created", path: "migration/V2__orders.sql" };
  const results = await Promise.all([
    invoke("createFlywaySql", writer.id, confirmation),
    invoke("createFlywaySql", writer.id, confirmation),
  ]);
  expect(results).toEqual([created, { status: "expired" }]);
  const createdPath = join(writer.cwd, created.path);
  expect(await readFile(createdPath, "utf8")).toBe("");
  expect(await readdir(join(repo, migration.folder))).toEqual([
    "V1__initial.sql",
  ]);
  expect(await readdir(join(other.cwd, migration.folder))).toEqual([
    "V1__initial.sql",
  ]);
  await unlink(createdPath);
  await expect(
    invoke("createFlywaySql", writer.id, confirmation),
  ).resolves.toEqual({ status: "expired" });
  expect(await readdir(join(writer.cwd, migration.folder))).toEqual([
    "V1__initial.sql",
  ]);
});

test("保存先確認を取り消した場合やアーカイブ後は SQL を作成しない", async ({
  onTestFinished,
}) => {
  const { writer, invoke } = await worktrees(onTestFinished);
  const events: unknown = await invoke("listFlywayCallbackEvents");
  expect(events).toContain("beforeMigrate");
  expect(events).toContain("afterMigrate");
  const preview = await invoke("previewFlywaySql", writer.id, migration);
  expect(preview).toMatchObject({ status: "ready" });
  await invoke("cancelFlywaySqlPreview", writer.id, preview.confirmation);
  await expect(
    invoke("createFlywaySql", writer.id, preview.confirmation),
  ).resolves.toEqual({ status: "expired" });
  const latest = await invoke("previewFlywaySql", writer.id, migration);
  await invoke("archive", writer.id, true);
  await expect(
    invoke("createFlywaySql", writer.id, latest.confirmation),
  ).resolves.toEqual({ status: "unavailable" });
  expect(await readdir(join(writer.cwd, migration.folder))).toEqual([
    "V1__initial.sql",
  ]);
});

test("表示を読み直した後は以前の保存先確認を使えない", async ({
  onTestFinished,
}) => {
  const { service, writer, invoke } = await worktrees(onTestFinished);
  const preview = await invoke("previewFlywaySql", writer.id, migration);
  expect(preview).toMatchObject({ status: "ready" });
  service.resetFlywaySqlPreviews();
  await expect(
    invoke("createFlywaySql", writer.id, preview.confirmation),
  ).resolves.toEqual({ status: "expired" });
  expect(await readdir(join(writer.cwd, migration.folder))).toEqual([
    "V1__initial.sql",
  ]);
});

test("保存先の確認中に新しい入力が届くと後から返った古い確認を破棄する", async ({
  onTestFinished,
}) => {
  const { writer, invoke } = await worktrees(onTestFinished);
  const release = deferred<void>();
  const occupied = withWorktreeLock(writer.cwd, () => release.promise);
  let first: Promise<unknown>;
  let second: Promise<unknown>;
  try {
    first = invoke("previewFlywaySql", writer.id, migration);
    second = invoke("previewFlywaySql", writer.id, {
      ...migration,
      version: "3",
    });
  } finally {
    release.resolve();
    await occupied;
  }
  await expect(first).resolves.toEqual({ status: "expired" });
  await expect(second).resolves.toMatchObject({
    status: "ready",
    path: "migration/V3__orders.sql",
  });
  await expect(
    invoke("previewFlywaySql", writer.id, { ...migration, version: "1" }),
  ).resolves.toEqual({
    status: "duplicate",
    path: "migration/V1__initial.sql",
  });
  expect(await readdir(join(writer.cwd, migration.folder))).toEqual([
    "V1__initial.sql",
  ]);
});

test("作成が作業ツリーの待ち行列にいる間に表示を再読み込みすると作成しない", async ({
  onTestFinished,
}) => {
  const { service, writer, invoke } = await worktrees(onTestFinished);
  const preview = await invoke("previewFlywaySql", writer.id, migration);
  expect(preview).toMatchObject({ status: "ready" });
  const release = deferred<void>();
  const occupied = withWorktreeLock(writer.cwd, () => release.promise);
  const writing = invoke("createFlywaySql", writer.id, preview.confirmation);
  service.resetFlywaySqlPreviews();
  release.resolve();
  await occupied;
  await expect(writing).resolves.toEqual({ status: "unavailable" });
  expect(await readdir(join(writer.cwd, migration.folder))).toEqual([
    "V1__initial.sql",
  ]);
});
