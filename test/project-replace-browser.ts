import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = mkdtempSync(join(tmpdir(), "grove-replacement-"));
const repo = join(scratch, "repo");
process.env.ADE_WORKTREES = join(scratch, "trees");
const db = join(scratch, "sessions.sqlite");
let service = new Service(db, () => {});
const browser = await launchChromium();
const original = "title = OLD_RATE\r\nleft = OLD_RATE; right = OLD_RATE\n";
const untouched = "archive = OLD_RATE\n";
try {
  mkdirSync(repo);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  writeFileSync(join(repo, "account.txt"), original);
  writeFileSync(join(repo, "ledger.txt"), original);
  writeFileSync(join(repo, "history.txt"), untouched);
  execFileSync("git", ["add", "."], { cwd: repo });
  execFileSync("git", [...testGitIdentity, "commit", "-qm", "base"], {
    cwd: repo,
  });
  for (const locale of ["ja", "en"] as const) {
    const ja = locale === "ja";
    const label = (japanese: string, english: string) =>
      ja ? japanese : english;
    const name = label("請求単価を更新", "Update billing rate");
    const { id, cwd } = await service.api.create(repo, name);
    const page = await browser.newPage({
      viewport: ja ? { width: 1280, height: 800 } : { width: 520, height: 780 },
    });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(12_000);
    await page.exposeFunction("invoke", (method: string, ...args: unknown[]) =>
      dispatchDesktopRequest(
        {
          ...service.api,
          flushDraftStorage: () => {},
          reloadRenderer: async () => {},
          setDialogLanguage: () => {},
          pluginCatalog: async () => "",
          choose: async () => repo,
          terminal: async () => {},
          input: () => {},
          terminalDrained: () => {},
        },
        method,
        args,
      ),
    );
    await page.addInitScript(
      ({ id, locale }) => {
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("grove.locale", locale);
        window.grove = { invoke: window.invoke, on: () => () => {} };
      },
      { id, locale },
    );
    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    await page.locator("footer").filter({ hasText: cwd }).waitFor();
    const dialog = page.getByRole("dialog", {
      name: label("作業ツリー内を検索", "Find in worktree"),
    });
    const open = async () => {
      await page.getByTestId("prompt").focus();
      await page.keyboard.press("Shift");
      await page.keyboard.press("Shift");
      await page
        .getByRole("button", {
          name: label("作業ツリー内を検索", "Find in worktree"),
        })
        .click();
      await dialog.waitFor();
    };
    const search = async (term = "OLD_RATE") => {
      await dialog
        .getByRole("combobox", {
          name: label("本文を検索", "Search file contents"),
        })
        .fill(term);
      await dialog
        .getByRole("button", { name: label("検索", "Search"), exact: true })
        .click();
    };
    const replace = dialog.getByRole("button", {
      name: label("置換対象を選ぶ", "Select replacements"),
    });
    const preview = dialog.getByRole("button", {
      name: label("差分を確認", "Preview changes"),
    });
    const apply = dialog.getByRole("button", {
      name: label("置換を適用", "Apply replacement"),
    });
    const screenshotDir = process.env.GROVE_REPLACE_SCREENSHOTS;
    const snapshot = async (state: string) => {
      if (screenshotDir)
        await page.screenshot({
          path: join(screenshotDir, `replace-${locale}-${state}.png`),
        });
    };
    await open();
    await search();
    await replace.click();
    await dialog
      .getByRole("textbox", { name: label("置換する文字列", "Replace with") })
      .fill("NEW_RATE");
    await dialog
      .getByRole("checkbox", { name: "account.txt:2", exact: true })
      .check();
    await dialog
      .getByRole("checkbox", {
        name: label(
          "ledger.txt の表示中の一致行",
          "Visible matches in ledger.txt",
        ),
      })
      .check();
    await snapshot("selection");
    await preview.click();
    await apply.waitFor();
    await dialog
      .getByText("left = NEW_RATE; right = NEW_RATE", { exact: true })
      .first()
      .waitFor();
    assert.equal(readFileSync(join(cwd, "account.txt"), "utf8"), original);
    assert.equal(readFileSync(join(cwd, "ledger.txt"), "utf8"), original);
    await snapshot("preview");
    await apply.click();
    await dialog
      .getByText(label("置換済み", "Replaced"), { exact: true })
      .last()
      .waitFor();
    assert.equal(
      readFileSync(join(cwd, "account.txt"), "utf8"),
      "title = OLD_RATE\r\nleft = NEW_RATE; right = NEW_RATE\n",
    );
    assert.equal(
      readFileSync(join(cwd, "ledger.txt"), "utf8"),
      original.replaceAll("OLD_RATE", "NEW_RATE"),
    );
    assert.equal(readFileSync(join(cwd, "history.txt"), "utf8"), untouched);
    assert.equal(readFileSync(join(repo, "account.txt"), "utf8"), original);
    await snapshot("result");

    await service.shutdown();
    service.store.db.close();
    service = new Service(db, () => {});
    await page.reload();
    await page.locator("footer").filter({ hasText: cwd }).waitFor();
    await open();
    await replace.click();
    const restore = dialog.getByRole("button", {
      name: label("account.txt を元に戻す", "Restore account.txt"),
    });
    await restore.click();
    await dialog
      .getByRole("button", {
        name: label("復元を適用", "Apply restore"),
      })
      .click();
    await dialog
      .getByText(label("復元済み", "Restored"), { exact: true })
      .waitFor();
    assert.equal(readFileSync(join(cwd, "account.txt"), "utf8"), original);
    assert.equal(
      readFileSync(join(cwd, "ledger.txt"), "utf8"),
      original.replaceAll("OLD_RATE", "NEW_RATE"),
    );
    if (ja) {
      await page.keyboard.press("Escape");
      await open();
      await search("NEW_RATE");
      await dialog
        .getByRole("option")
        .filter({ hasText: "ledger.txt" })
        .first()
        .click();
      await dialog.waitFor({ state: "hidden" });
      const editorLine = page
        .locator(".gc-host .view-line")
        .filter({ hasText: "title = NEW_RATE" });
      await editorLine.click();
      await page.keyboard.press("End");
      await page.keyboard.insertText(" 下書き");
      await editorLine.filter({ hasText: "下書き" }).waitFor();
      await page.locator(".gc-bar").filter({ hasText: "未保存" }).waitFor();

      const diskVersion = original.replaceAll("OLD_RATE", "NEW_RATE");
      async function checkBlocked(
        action: "replace" | "restore",
        source: "open" | "closed",
      ) {
        await open();
        if (action === "replace") await search("NEW_RATE");
        await replace.click();
        if (action === "replace") {
          await dialog
            .getByRole("textbox", { name: "置換する文字列" })
            .fill("FINAL_RATE");
          await dialog
            .getByRole("checkbox", { name: "ledger.txt:1", exact: true })
            .check();
          await preview.click();
          await apply.click();
        } else {
          await dialog
            .getByRole("button", { name: "ledger.txt を元に戻す" })
            .click();
          await dialog.getByRole("button", { name: "復元を適用" }).click();
        }
        await dialog
          .getByRole("alert")
          .filter({ hasText: "未保存の編集があります" })
          .waitFor();
        assert.equal(
          readFileSync(join(cwd, "ledger.txt"), "utf8"),
          diskVersion,
        );
        await snapshot(`draft-${source}-${action}`);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
      }

      await checkBlocked("replace", "open");
      await checkBlocked("restore", "open");
      await editorLine.filter({ hasText: "下書き" }).waitFor();
      await page.waitForFunction(
        (session) =>
          new Promise<boolean>((resolve) => {
            const request = indexedDB.open("grove-recovery");
            request.onsuccess = () => {
              const database = request.result;
              const saved = database
                .transaction("buffers")
                .objectStore("buffers")
                .get(JSON.stringify([session, "ledger.txt"]));
              saved.onsuccess = () => {
                database.close();
                resolve(String(saved.result?.text).includes("下書き"));
              };
              saved.onerror = () => {
                database.close();
                resolve(false);
              };
            };
            request.onerror = () => resolve(false);
          }),
        id,
      );
      page.once("dialog", (confirmation) => void confirmation.accept());
      await page
        .getByRole("button", { name: "history.txt", exact: true })
        .click();
      await page
        .locator(".gc-host .view-line")
        .filter({ hasText: "archive = OLD_RATE" })
        .waitFor();
      await checkBlocked("replace", "closed");
      await checkBlocked("restore", "closed");
    } else {
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
    }
    const interruptedFile = join(cwd, "manual.txt");
    writeFileSync(interruptedFile, "以前\n");
    const child = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "fixtures/replace-crash.ts"), db, id],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          GROVE_REPLACEMENT_FAULT_MODE: "after",
          GROVE_REPLACEMENT_FAULT_FILE: "manual.txt",
        },
      },
    );
    assert.equal(child.signal, "SIGKILL", child.stderr);
    await open();
    await replace.click();
    await dialog
      .getByRole("button", {
        name: label(
          "manual.txt の退避内容を確認",
          "View backup for manual.txt",
        ),
      })
      .click();
    const before = dialog.getByRole("textbox", {
      name: label("置換前", "Before replacement"),
      exact: true,
    });
    const present = dialog.getByRole("textbox", {
      name: label("現在のファイル", "Current file"),
      exact: true,
    });
    assert.equal(await before.inputValue(), "以前\n");
    assert.equal(await present.inputValue(), "以後\n");

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      dialog
        .getByRole("button", {
          name: label("退避ファイルを保存", "Save backup file"),
        })
        .click(),
    ]);
    const saved = join(scratch, "manual-backup.txt");
    await download.saveAs(saved);
    assert.equal(readFileSync(saved, "utf8"), "以前\n");

    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await dialog
      .getByRole("button", {
        name: label("置換前の全文をコピー", "Copy full backup"),
      })
      .click();
    await dialog
      .getByText(
        label("置換前の全文をコピーしました。", "Copied the full backup."),
      )
      .waitFor();
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      "以前\n",
    );
    assert.equal(readFileSync(interruptedFile, "utf8"), "以後\n");
    await snapshot("interrupted-backup");
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  rmSync(scratch, { recursive: true, force: true });
}
