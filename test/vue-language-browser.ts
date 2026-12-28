import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "../src/service.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { launchChromium } from "./chromium.ts";
import {
  componentFile,
  deliveryFile,
  pageVue,
  vueConfiguration,
  vueFile,
  vueProject,
} from "./fixtures/vueLanguage.ts";

const nodeModules = process.env.GROVE_VUE_NODE_MODULES;
assert(
  nodeModules,
  "GROVE_VUE_NODE_MODULES に Vue と両サーバーを導入した node_modules の絶対パスを指定してください。",
);
const root = await mkdtemp(join(tmpdir(), "grove-vue-browser-"));
process.env.ADE_WORKTREES = join(root, "worktrees");
const repo = join(root, "repo");
const service = new Service(join(root, "profile.sqlite"), () => {});
const config = vueConfiguration(nodeModules);

try {
  await mkdir(repo);
  await vueProject(repo);
  const browser = await launchChromium();
  try {
    for (const locale of ["ja", "en"] as const) {
      const ja = locale === "ja";
      const session = await service.api.create(repo, locale);
      await symlink(nodeModules, join(session.cwd, "node_modules"), "dir");
      const page = await browser.newPage({
        viewport: ja
          ? { width: 1440, height: 900 }
          : { width: 950, height: 760 },
      });
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      page.setDefaultTimeout(15_000);
      await page.exposeFunction("invoke", (key: string, ...args: unknown[]) =>
        dispatchDesktopRequest(
          {
            ...service.api,
            choose: async () => undefined,
            flushDraftStorage: () => {},
            reloadRenderer: async () => {},
            setDialogLanguage: () => {},
            pluginCatalog: async () => "",
            terminal: async () => {},
            input: () => {},
            terminalDrained: () => {},
          },
          key,
          args,
        ),
      );
      await page.addInitScript(
        ({ id, path, locale }) => {
          localStorage.setItem("grove.locale", locale);
          localStorage.setItem("current", JSON.stringify(id));
          localStorage.setItem("editing", "true");
          localStorage.setItem("selected", JSON.stringify(path));
          Reflect.set(window, "grove", {
            invoke: Reflect.get(window, "invoke"),
            on: () => () => {},
          });
        },
        { id: session.id, path: vueFile, locale },
      );
      await page.goto(new URL("../dist/index.html", import.meta.url).href);
      await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
      const screenshots = process.env.GROVE_VUE_SCREENSHOTS;
      async function screenshot(state: string) {
        if (screenshots)
          await page.screenshot({
            path: `${screenshots}-${locale}-${state}.png`,
          });
      }

      const panelName = ja ? "言語サーバー" : "Language server";
      const configure = ja ? "言語サーバーを設定" : "Configure language server";
      const primaryLabel = ja
        ? "実行ファイルの絶対パス"
        : "Executable absolute path";
      const primaryArgs = ja
        ? "引数（JSON 文字列の配列）"
        : "Arguments (JSON array of strings)";
      const companionLabel = ja
        ? "TypeScript サーバーの絶対パス"
        : "TypeScript server absolute path";
      const tsserverLabel = ja
        ? "tsserver.js の絶対パス"
        : "tsserver.js absolute path";
      const pluginLabel = ja
        ? "Vue TypeScript プラグインの検索先（絶対パス）"
        : "Vue TypeScript plugin location (absolute path)";
      const toolbar = page.getByRole("button", {
        name: panelName,
        exact: true,
      });
      await toolbar.click();
      const panel = page.getByRole("region", { name: panelName, exact: true });
      await panel.getByRole("button", { name: configure }).click();
      const dialog = page.getByRole("dialog", { name: configure });
      await dialog
        .getByRole("textbox", { name: primaryLabel, exact: true })
        .fill(config.executable);
      await dialog
        .getByRole("textbox", { name: primaryArgs, exact: true })
        .fill(JSON.stringify(config.args));
      await dialog
        .getByRole("textbox", { name: companionLabel })
        .fill(config.vueTypeScript.executable);
      await dialog
        .getByRole("textbox", { name: tsserverLabel })
        .fill(config.vueTypeScript.tsserver);
      await dialog
        .getByRole("textbox", { name: pluginLabel })
        .fill(config.vueTypeScript.pluginLocation);
      await dialog
        .getByRole("button", { name: ja ? "実行内容を確認" : "Review launch" })
        .click();

      const confirmation = page.getByRole("dialog", {
        name: ja
          ? "言語サーバーの起動を確認"
          : "Confirm language server launch",
      });
      await confirmation.getByText(session.cwd, { exact: true }).waitFor();
      await confirmation.getByText(companionLabel, { exact: true }).waitFor();
      await confirmation
        .getByText(config.vueTypeScript.tsserver, { exact: true })
        .waitFor();
      await confirmation.getByText(pluginLabel, { exact: true }).waitFor();
      const heading = confirmation.getByRole("heading");
      assert.ok(
        await heading.evaluate((element) => {
          const content = element.parentElement?.getBoundingClientRect();
          return content && element.getBoundingClientRect().top >= content.top;
        }),
        "確認画面の見出しはスクロール範囲の外に表示する",
      );
      assert.equal(service.api.languageServerStatus(session.id), undefined);
      await screenshot("approval");
      await confirmation
        .getByRole("button", {
          name: ja ? "標準入出力で起動" : "Launch over stdio",
        })
        .click();
      await panel
        .getByText(ja ? "接続済み" : "Connected", { exact: true })
        .waitFor();
      const editor = page.locator(".gc-file-host");
      const lines = editor.locator(".view-line");
      const component = lines.filter({
        hasText: '<price-card display-title="Lunch">',
      });
      await component.click();
      await page.keyboard.press("End");
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.insertText(" it");
      await panel
        .getByRole("button", {
          name: ja ? "補完を表示" : "Show completion",
        })
        .click();
      const candidate = editor
        .locator(".suggest-widget")
        .getByText("item-count", { exact: true });
      await candidate.waitFor();
      await screenshot("completion");
      await candidate.click();
      await page.keyboard.insertText("2");
      await lines.filter({ hasText: 'item-count="2"' }).waitFor();
      assert.equal(await readFile(join(session.cwd, vueFile), "utf8"), pageVue);
      await page.keyboard.press("Escape");
      await lines.filter({ hasText: "<template #actions>" }).click();
      await page.keyboard.press("Home");
      for (let character = 0; character < "<template #act".length; character++)
        await page.keyboard.press("ArrowRight");
      for (let character = 0; character < "ions".length; character++)
        await page.keyboard.press("Delete");
      await panel
        .getByRole("button", {
          name: ja ? "補完を表示" : "Show completion",
        })
        .click();
      const slot = editor
        .locator(".suggest-widget")
        .getByText("actions", { exact: true });
      await slot.waitFor();
      await screenshot("slot");
      await slot.click();
      await lines.filter({ hasText: "<template #actions>" }).waitFor();
      await page.keyboard.press("Escape");
      await page.keyboard.press("Control+s");
      await panel
        .getByRole("button", { name: ja ? "定義を検索" : "Find definition" })
        .waitFor();
      const updatedComponent = lines.filter({ hasText: 'item-count="2"' });
      await updatedComponent.click();
      await page.keyboard.press("Home");
      for (let character = 0; character < "<price".length; character++)
        await page.keyboard.press("ArrowRight");
      const definition = ja ? "定義を検索" : "Find definition";
      await panel.getByRole("button", { name: definition }).click();
      const target = panel
        .getByRole("region", { name: definition })
        .getByRole("button", {
          name: new RegExp(`^${componentFile}:`),
        });
      await target.waitFor();
      await screenshot("definition");
      await target.click();
      await lines.filter({ hasText: "defineProps" }).waitFor();
      await page.getByText(vueFile, { exact: true }).click();
      const callLine = lines.filter({ hasText: "return driver.deliver()" });
      await callLine.click();
      await page.keyboard.press("Control+Home");
      const methodLine = pageVue
        .split("\n")
        .findIndex((line) => line.includes("return driver.deliver()"));
      for (let line = 0; line < methodLine; line++)
        await page.keyboard.press("ArrowDown");
      for (const _ of "  return driver.de")
        await page.keyboard.press("ArrowRight");
      await toolbar.click();
      const implementation = ja ? "実装関係を検索" : "Find implementations";
      await panel.getByRole("button", { name: implementation }).click();
      const implementations = panel.getByRole("region", {
        name: implementation,
      });
      const bike = implementations.getByRole("button", {
        name: `${deliveryFile}:5:3`,
      });
      await bike.waitFor();
      assert.deepEqual(
        (await implementations.getByRole("button").allTextContents()).sort(),
        [`${deliveryFile}:5:3`, `${deliveryFile}:8:3`],
      );
      await screenshot("implementations");
      await bike.click();
      await lines.filter({ hasText: 'return "bike"' }).waitFor();
      await screenshot("implementation");
      assert.deepEqual(pageErrors, []);
      const status = service.api.languageServerStatus(session.id);
      assert.equal(status?.state, "connected");
      await service.api.languageServerStop(session.id, status.id);
      await page.close();
    }
  } finally {
    await browser.close();
  }
} finally {
  await service.shutdown();
  service.store.db.close();
  await rm(root, { recursive: true, force: true });
}
