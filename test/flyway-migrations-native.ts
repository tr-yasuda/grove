import { closeTestApp } from "./fixtures/closeTestApp.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron } from "playwright";
import { acquireProfile } from "../src/persistence/lease.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

type ShutdownGate = { windowClosed: Promise<void>; release: () => void };

const project = resolve(import.meta.dirname, "..");
const executablePath: unknown = createRequire(import.meta.url)("electron");
assert(typeof executablePath === "string");
const scratch = realpathSync(
  mkdtempSync(join(tmpdir(), "grove-flyway-native-")),
);
const repository = join(scratch, "repo");
const profile = join(scratch, "profile");
const outside = join(scratch, "outside");
const folder = "app/db";
const sentinel = "keep.sql";
process.env.ADE_WORKTREES = join(scratch, "worktrees");

try {
  mkdirSync(join(repository, folder), { recursive: true });
  mkdirSync(profile);
  mkdirSync(outside);
  writeFileSync(join(outside, sentinel), "SELECT 42;");
  writeFileSync(join(repository, folder, "V1__initial.sql"), "SELECT 1;");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-qb", "main", "--template=");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "初期状態");
  const service = new Service(join(profile, "grove.sqlite"), () => {});
  let session;
  try {
    session = await service.api.create(repository, "Flyway の確認");
  } finally {
    await service.shutdown();
    service.store.db.close();
  }
  const destination = join(session.cwd, folder);
  symlinkSync(outside, join(session.cwd, "linked"));
  const app = await _electron.launch({
    executablePath,
    args: [project, `--user-data-dir=${profile}`, ...process.argv.slice(2)],
    cwd: project,
    chromiumSandbox: true,
    timeout: 15_000,
  });
  let exited = false;
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(8_000);
    await page
      .getByRole("region", { name: "セッション一覧" })
      .getByRole("button", { name: /^Flyway の確認/ })
      .click();
    await page.getByTitle("コマンドパレット", { exact: true }).click();
    const palette = page.getByRole("dialog", { name: "コマンドパレット" });
    await palette.getByRole("combobox").fill("Flyway");
    await palette.getByRole("option", { name: /Flyway SQL を作成/ }).click();
    const dialog = page.getByRole("dialog", { name: "Flyway SQL を作成" });
    const location = dialog.getByRole("textbox", {
      name: "作業ツリー内のフォルダー",
    });
    const version = dialog.getByRole("textbox", { name: "バージョン" });
    const description = dialog.getByRole("textbox", { name: "説明" });
    const preview = dialog.getByRole("button", { name: "保存先を確認" });
    const create = dialog.getByRole("button", { name: "作成して開く" });
    await location.fill("linked");
    await version.fill("2");
    await description.fill("orders");
    await preview.click();
    await dialog.getByRole("alert").waitFor();
    assert.equal(await create.count(), 0);
    assert.deepEqual(readdirSync(outside), [sentinel]);

    await location.fill(folder);
    await preview.click();
    await dialog
      .getByText(`${folder}/V2__orders.sql`, { exact: true })
      .waitFor();
    // Exercise the native open flags after all JavaScript path checks passed.
    await app.evaluate(
      async (_electron, { destination, outside }) => {
        const filesystem = process.getBuiltinModule("node:fs/promises");
        const modules = process.getBuiltinModule("node:module");
        if (!filesystem || !modules)
          throw Error("ファイルシステムの試験を準備できませんでした。");
        const nativeOpen = filesystem.open;
        filesystem.open = async (...args: Parameters<typeof nativeOpen>) => {
          if (String(args[0]).endsWith("/V2__orders.sql")) {
            filesystem.open = nativeOpen;
            modules.syncBuiltinESMExports();
            await filesystem.rename(destination, destination + "-moved");
            await filesystem.symlink(outside, destination);
          }
          return nativeOpen(...args);
        };
        modules.syncBuiltinESMExports();
      },
      { destination, outside },
    );
    await create.click();
    await dialog.getByRole("alert").waitFor();
    assert.deepEqual(readdirSync(outside), [sentinel]);
    assert.equal(readFileSync(join(outside, sentinel), "utf8"), "SELECT 42;");

    await location.fill("app/db-moved");
    await version.fill("3");
    await preview.click();
    await dialog
      .getByText("app/db-moved/V3__orders.sql", { exact: true })
      .waitFor();
    await create.click();
    await dialog.waitFor({ state: "hidden" });
    await page
      .getByTitle("app/db-moved/V3__orders.sql", { exact: true })
      .waitFor();
    assert.equal(
      readFileSync(join(session.cwd, "app/db-moved/V3__orders.sql"), "utf8"),
      "",
    );
    assert.deepEqual(readdirSync(join(repository, folder)), [
      "V1__initial.sql",
    ]);

    await page.getByTitle("コマンドパレット", { exact: true }).click();
    await palette.getByRole("combobox").fill("Flyway");
    await palette.getByRole("option", { name: /Flyway SQL を作成/ }).click();
    await location.fill("app/db-moved");
    await version.fill("4");
    await description.fill("orders");
    await preview.click();
    await dialog
      .getByText("app/db-moved/V4__orders.sql", { exact: true })
      .waitFor();
    const shutdownFile = "V4__orders.sql";
    await app.evaluate(({ BrowserWindow }, filename) => {
      const filesystem = process.getBuiltinModule("node:fs/promises");
      const modules = process.getBuiltinModule("node:module");
      if (!filesystem || !modules)
        throw Error("ファイルシステムの試験を準備できませんでした。");
      let reportClosed!: () => void;
      let release!: () => void;
      const windowClosed = new Promise<void>((resolve) => {
        reportClosed = resolve;
      });
      const readyToWrite = new Promise<void>((resolve) => {
        release = resolve;
      });
      Reflect.set(process, "flywayShutdownGate", {
        windowClosed,
        release,
      } satisfies ShutdownGate);
      const nativeOpen = filesystem.open;
      filesystem.open = async (...args: Parameters<typeof nativeOpen>) => {
        if (String(args[0]).endsWith(`/${filename}`)) {
          filesystem.open = nativeOpen;
          modules.syncBuiltinESMExports();
          const window = BrowserWindow.getAllWindows()[0];
          window.once("closed", reportClosed);
          window.close();
          await readyToWrite;
        }
        return nativeOpen(...args);
      };
      modules.syncBuiltinESMExports();
    }, shutdownFile);
    const closed = app.waitForEvent("close");
    try {
      await create.click();
      await app.evaluate(async () => {
        const gate = Reflect.get(process, "flywayShutdownGate") as ShutdownGate;
        await gate.windowClosed;
        // Let shutdown reach the profile lease while the file operation is gated.
        await new Promise<void>((resolve) => setTimeout(resolve, 800));
      });
      const earlyUnlock = acquireProfile(join(profile, "grove.lock.sqlite"));
      earlyUnlock?.();
      assert.equal(
        earlyUnlock,
        undefined,
        "SQL の作成待ちの間にプロファイルのロックが外れました。",
      );
    } finally {
      await app
        .evaluate(() => {
          const gate = Reflect.get(
            process,
            "flywayShutdownGate",
          ) as ShutdownGate;
          gate.release();
        })
        .catch(() => {});
    }
    await closed;
    exited = true;
    assert.equal(
      readFileSync(join(session.cwd, "app/db-moved", shutdownFile), "utf8"),
      "",
    );
    const unlock = acquireProfile(join(profile, "grove.lock.sqlite"));
    assert(unlock);
    unlock();
  } finally {
    if (!exited) await closeTestApp(app);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
