import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = await mkdtemp(join(tmpdir(), "grove-copyright-notice-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const service = new Service(join(scratch, "profile.sqlite"), () => {});
const browser = await launchChromium();
const file = "checks.mjs";
const shebang = "#!/usr/bin/env node\r\n";
const license = "// SPDX-License-Identifier: MIT\r\n";
const directive = "// eslint-disable-next-line no-console\r\n";
const program = 'console.log("Local checks");';
const original = `${shebang}${license}${directive}${program}\r\n`;
const notice = "Copyright 2026 Grove contributors";
const updated = "Copyright 2026–2027 Grove contributors";
const screenshots = process.env.GROVE_COPYRIGHT_SCREENSHOTS;

try {
  const repository = join(scratch, "repo");
  await mkdir(repository);
  await writeFile(join(repository, file), original);
  await writeFile(
    join(repository, "vendor.mjs"),
    `/* Copyright 2024 External contributors */\n${program}\n`,
  );
  execFileSync("git", ["init", "-q"], { cwd: repository });
  execFileSync("git", ["add", "."], { cwd: repository });
  execFileSync("git", [...testGitIdentity, "commit", "-qm", "base"], {
    cwd: repository,
  });

  for (const locale of ["ja", "en"] as const) {
    const ja = locale === "ja";
    const label = (japanese: string, english: string) =>
      ja ? japanese : english;
    const session = await service.api.create(repository, `copyright-${locale}`);
    const absolute = join(session.cwd, file);
    const page = await browser.newPage({
      viewport: { width: ja ? 1240 : 580, height: 780 },
    });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(10_000);
    await page.exposeFunction("invoke", (method: string, ...args: unknown[]) =>
      dispatchDesktopRequest(
        {
          ...service.api,
          flushDraftStorage: () => {},
          reloadRenderer: async () => {},
          setDialogLanguage: () => {},
          pluginCatalog: async () => "",
          choose: async () => repository,
          terminal: async () => {},
          input: () => {},
          terminalDrained: () => {},
        },
        method,
        args,
      ),
    );
    await page.addInitScript(
      ({ id, file, locale }) => {
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("selected", JSON.stringify(file));
        localStorage.setItem("editing", "true");
        localStorage.setItem("grove.locale", locale);
        window.grove = { invoke: window.invoke, on: () => () => {} };
      },
      { id: session.id, file, locale },
    );
    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    const editor = page.locator('.gc-file-host[aria-busy="false"]');
    const lines = editor.locator(".view-line");
    const action = page.getByRole("button", {
      name: label("著作権通知", "Copyright notice"),
      exact: true,
    });
    const dialog = page.getByRole("dialog", {
      name: label("著作権通知", "Copyright notice"),
      exact: true,
    });
    const preview = page.getByRole("dialog", {
      name: label("著作権通知の差分", "Copyright notice preview"),
    });
    const previewButton = dialog.getByRole("button", {
      name: label("差分を確認", "Preview changes"),
    });
    const apply = preview.getByRole("button", {
      name: label("適用", "Apply"),
      exact: true,
    });
    const text = dialog.getByRole("textbox", {
      name: label("通知文", "Notice text"),
      exact: true,
    });
    const profileName = dialog.getByRole("textbox", {
      name: label("プロファイル名", "Profile name"),
    });
    const saveProfile = dialog.getByRole("button", {
      name: label("プロファイルを保存", "Save profile"),
    });
    const saveFile = page.getByRole("button", {
      name: label("保存", "Save"),
      exact: true,
    });

    await lines.filter({ hasText: program }).click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(" // local draft");
    await lines.filter({ hasText: "local draft" }).waitFor();
    await action.click();
    await dialog.getByText(file, { exact: true }).waitFor();
    await profileName.fill("Grove");
    await text.fill(notice);
    await saveProfile.click();
    await dialog
      .getByText(label("プロファイルを保存しました。", "Profile saved."))
      .waitFor();
    if (screenshots)
      await page.screenshot({
        path: join(screenshots, `profile-${locale}.png`),
      });
    await previewButton.click();
    await preview
      .locator(".modified .view-line")
      .filter({ hasText: "Copyright 2026" })
      .waitFor();
    await preview.getByText(file, { exact: true }).waitFor();
    if (screenshots)
      await page.screenshot({
        path: join(screenshots, `insert-${locale}.png`),
      });
    assert.equal(await readFile(absolute, "utf8"), original);
    await page.keyboard.press("Escape");
    await dialog.waitFor();
    assert.equal(
      await lines.filter({ hasText: "Grove contributors" }).count(),
      0,
    );
    await previewButton.click();
    await apply.click();
    await lines.filter({ hasText: "Grove contributors" }).waitFor();
    await lines.filter({ hasText: "local draft" }).waitFor();
    assert.equal(await readFile(absolute, "utf8"), original);
    await page.waitForFunction(() =>
      document.querySelector(".gc-file-host")?.contains(document.activeElement),
    );
    await page.keyboard.insertText(" continued");
    await lines.filter({ hasText: "local draft continued" }).waitFor();
    await page.keyboard.press("ControlOrMeta+z");
    await lines
      .filter({ hasText: "local draft continued" })
      .waitFor({ state: "hidden" });
    await page.keyboard.press("ControlOrMeta+z");
    await lines
      .filter({ hasText: "Grove contributors" })
      .waitFor({ state: "hidden" });
    await lines.filter({ hasText: "local draft" }).waitFor();
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await lines.filter({ hasText: "Grove contributors" }).waitFor();
    await saveFile.click();
    await page.getByText(label("保存済み", "Saved"), { exact: true }).waitFor();
    assert.equal(
      await readFile(absolute, "utf8"),
      `${shebang}// ${notice}\r\n\r\n${license}${directive}${program} // local draft\r\n`,
    );
    assert.equal(await readFile(join(repository, file), "utf8"), original);

    await page.reload();
    await lines.filter({ hasText: "Grove contributors" }).waitFor();
    await action.click();
    await dialog
      .getByRole("combobox", { name: label("プロファイル", "Profile") })
      .selectOption("Grove");
    assert.equal(await text.inputValue(), notice);
    await text.fill(updated);
    await dialog
      .getByRole("textbox", {
        name: label("置き換える旧通知文", "Old notice to replace"),
      })
      .fill(notice);
    await previewButton.click();
    await preview
      .locator(".modified .view-line")
      .filter({ hasText: "Copyright 2026" })
      .waitFor();
    if (screenshots)
      await page.screenshot({
        path: join(screenshots, `update-${locale}.png`),
      });
    await apply.click();
    await lines.filter({ hasText: "2026–2027" }).waitFor();
    await saveFile.click();
    await page.getByText(label("保存済み", "Saved"), { exact: true }).waitFor();
    assert.equal(
      await readFile(absolute, "utf8"),
      `${shebang}// ${updated}\r\n\r\n${license}${directive}${program} // local draft\r\n`,
    );

    await page
      .getByRole("button", { name: label("ファイル", "Files"), exact: true })
      .click();
    await page.getByTitle("vendor.mjs", { exact: true }).click();
    await action.click();
    await dialog
      .getByRole("combobox", { name: label("プロファイル", "Profile") })
      .selectOption("Grove");
    await dialog.getByText("vendor.mjs", { exact: true }).waitFor();
    await previewButton.click();
    await dialog
      .getByRole("alert")
      .getByText(
        label(
          "先頭に著作権通知があります。",
          "This file starts with a copyright notice.",
        ),
        { exact: false },
      )
      .waitFor();
    assert.equal(await preview.count(), 0);
    assert.equal(
      await readFile(join(session.cwd, "vendor.mjs"), "utf8"),
      `/* Copyright 2024 External contributors */\n${program}\n`,
    );
    assert.deepEqual(errors, []);
    await page.close();
  }
  process.stdout.write(
    "著作権通知のプロファイル、差分、適用、Undo、保存、既存表記の保護を日英の Chromium で確認しました。\n",
  );
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  await rm(scratch, { recursive: true, force: true });
}
