import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Browser } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { browserSignal } from "./browserSignal.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = await mkdtemp(join(tmpdir(), "grove-angular-related-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repository = join(scratch, "repo");
const service = new Service(join(scratch, "profile.sqlite"), () => {});
const sourcePath = "src/receipt.ts";
const templatePath = "src/views/sale.tpl";
const stylePath = "src/receipt.scss";
const source = `import { Component as AngularComponent } from '@angular/core';

@AngularComponent({ templateUrl: './views/sale.tpl', styleUrl: './receipt.scss' })
export class Receipt {}
`;
let browser: Browser | undefined;

try {
  await mkdir(join(repository, "src/views"), { recursive: true });
  await writeFile(join(repository, sourcePath), source);
  await writeFile(join(repository, templatePath), "<p>領収書</p>\n");
  await writeFile(join(repository, stylePath), ".receipt { color: green; }\n");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "領収書の画面");
  const session = await service.api.create(repository, "Angular の画面を編集");
  browser = await launchChromium();
  const page = await browser.newPage({
    viewport: { width: 1360, height: 850 },
  });
  const operationTimeoutMs = 4_000;
  page.setDefaultTimeout(operationTimeoutMs);
  const sourceRead = browserSignal(
    "英語画面のコンポーネントの読み込み",
    operationTimeoutMs,
  );
  let reloading = false;
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.exposeFunction("invoke", (method: string, ...args: unknown[]) =>
    dispatchDesktopRequest(
      {
        ...service.api,
        readEditorText: async (id, path) => {
          const read = service.api.readEditorText(id, path);
          if (!reloading || id !== session.id || path !== sourcePath)
            return read;
          const text = await read.catch(sourceRead.fail);
          sourceRead.resolve();
          return text;
        },
        choose: async () => undefined,
        flushDraftStorage: () => {},
        reloadRenderer: async () => {},
        setDialogLanguage: () => {},
        pluginCatalog: async () => "",
        terminal: async () => {},
        input: () => {},
        terminalDrained: () => {},
      },
      method,
      args,
    ),
  );
  await page.addInitScript(
    ({ id, sourcePath }) => {
      if (!localStorage.getItem("grove.locale"))
        localStorage.setItem("grove.locale", "ja");
      localStorage.setItem("current", JSON.stringify(id));
      localStorage.setItem("editing", "true");
      localStorage.setItem("selected", JSON.stringify(sourcePath));
      window.grove = { invoke: window.invoke, on: () => () => {} };
    },
    { id: session.id, sourcePath },
  );
  const baseline = process.env.GROVE_ANGULAR_BASELINE;
  await page.goto(
    baseline
      ? pathToFileURL(join(baseline, "index.html")).href
      : new URL("../dist/index.html", import.meta.url).href,
  );
  const editor = page.locator('.gc-file-host[aria-busy="false"]');
  await editor.locator(".view-lines").filter({ hasText: "Receipt" }).waitFor();
  await page
    .getByRole("button", { name: "Angular の関連ファイル", exact: true })
    .click();
  const related = page.getByRole("region", { name: "Angular の関連ファイル" });
  await related
    .getByRole("button", { name: `テンプレート ${templatePath}` })
    .click();
  await editor.locator(".view-lines").filter({ hasText: "領収書" }).waitFor();
  await page
    .getByRole("button", { name: "Angular の関連ファイル", exact: true })
    .click();
  await related
    .getByRole("button", { name: `コンポーネント ${sourcePath} Receipt` })
    .click();
  await editor
    .locator(".view-lines")
    .filter({ hasText: "class Receipt" })
    .waitFor();
  await page
    .getByRole("button", { name: "Angular の関連ファイル", exact: true })
    .click();
  const style = related.getByRole("button", {
    name: `スタイル ${stylePath} Receipt`,
  });
  await style.waitFor();
  const screenshots = process.env.GROVE_ANGULAR_SCREENSHOTS;
  if (screenshots) await page.screenshot({ path: `${screenshots}-ja.png` });
  const checkout = service.store.get(session.id).cwd;
  await writeFile(join(checkout, stylePath), ".receipt { color: teal; }\n");
  await style.click();
  await related.getByRole("alert").waitFor();
  await editor
    .locator(".view-lines")
    .filter({ hasText: "class Receipt" })
    .waitFor();
  await related.getByRole("button", { name: "閉じる" }).click();
  await page
    .getByRole("button", { name: "Angular の関連ファイル", exact: true })
    .click();
  await style.click();
  await editor
    .locator(".view-lines")
    .filter({ hasText: "color: teal" })
    .waitFor();
  await page
    .getByRole("button", { name: "Angular の関連ファイル", exact: true })
    .click();
  await related
    .getByRole("button", { name: `コンポーネント ${sourcePath} Receipt` })
    .click();
  const declaration = editor
    .locator(".view-line")
    .filter({ hasText: "class Receipt" });
  await declaration.waitFor();
  await editor.locator(".monaco-editor.focused").waitFor();
  await page.keyboard.insertText("/*未保存の編集*/");
  await page
    .getByRole("button", { name: "Angular の関連ファイル", exact: true })
    .filter({ visible: true })
    .and(page.locator(":disabled"))
    .waitFor();
  assert.match(
    await editor
      .locator(".view-line")
      .filter({ hasText: "未保存の編集" })
      .innerText(),
    /class\s+\/\*未保存の編集\*\/Receipt/,
  );
  await page.keyboard.press("Control+z");
  await declaration.waitFor();
  await page.setViewportSize({ width: 920, height: 800 });
  await page.evaluate(() => localStorage.setItem("grove.locale", "en"));
  reloading = true;
  await page.reload();
  await sourceRead.wait();
  await declaration.waitFor();
  const english = page.getByRole("button", {
    name: "Angular related files",
    exact: true,
  });
  await english.click();
  const englishPanel = page.getByRole("region", {
    name: "Angular related files",
  });
  await englishPanel
    .getByRole("button", { name: `Template ${templatePath} Receipt` })
    .waitFor();
  if (screenshots) await page.screenshot({ path: `${screenshots}-en.png` });
  await page.keyboard.press("Escape");
  await englishPanel.waitFor({ state: "hidden" });
  await editor.locator(".monaco-editor.focused").waitFor();
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await service.shutdown();
  await rm(scratch, { recursive: true, force: true });
}
