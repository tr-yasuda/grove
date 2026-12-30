import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { Browser, Page } from "playwright";
import { Service } from "../src/service.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { launchChromium } from "./chromium.ts";
import {
  checkoutBeanPath,
  checkoutBeanSource,
  checkoutViewPath,
  checkoutViewSource,
} from "./fixtures/facelets.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

test(
  "Chromium で Facelets の読取・書込候補を選び、開いた Java 宣言の行を編集できる",
  { timeout: 90_000, skip: !jdkCompilerAvailable() },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-facelets-browser-"));
    const repository = join(scratch, "repo");
    const previousWorktrees = process.env.ADE_WORKTREES;
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    const beanWithOverloads = checkoutBeanSource.replace(
      "\n}",
      "\n    public void setPriority(Integer value) {} public void setPriority(String value) {}\n}",
    );
    const deepViewPath = checkoutViewPath.replace(
      "checkout.xhtml",
      "deep.xhtml",
    );
    const deepViewSource = checkoutViewSource.replace(
      "</html>",
      "<x>".repeat(30_000) + "</x>".repeat(30_000) + "</html>",
    );
    let browser: Browser | undefined;
    try {
      for (const [path, source] of [
        [checkoutBeanPath, beanWithOverloads],
        [deepViewPath, deepViewSource],
        [
          checkoutViewPath,
          checkoutViewSource.replace(
            "</html>",
            '  <h:outputText value="#{checkout.email}"/>\n  <h:inputText value="#{checkout.priority}"/>\n</html>',
          ),
        ],
      ]) {
        await mkdir(dirname(join(repository, path)), { recursive: true });
        await writeFile(join(repository, path), source);
      }
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      const session = await service.create(repository, "注文画面");
      browser = await launchChromium();
      const errors: string[] = [];
      const screenshots = process.env.GROVE_FACELETS_SCREENSHOTS;
      const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
        ...service.api,
        choose: async () => undefined,
        terminal: async () => {},
        input: () => {},
        terminalDrained: () => {},
        flushDraftStorage: () => {},
        reloadRenderer: async () => {},
        setDialogLanguage: () => {},
        pluginCatalog: async () => "",
      };
      async function openView(
        page: Page,
        locale: "ja" | "en",
        path = checkoutViewPath,
      ) {
        page.setDefaultTimeout(12_000);
        page.on("pageerror", (error) => errors.push(error.message));
        await page.exposeFunction(
          "invoke",
          (operation: string, ...args: unknown[]) =>
            dispatchDesktopRequest(handlers, operation, args),
        );
        await page.addInitScript(
          ({ id, path, locale }) => {
            localStorage.setItem("current", JSON.stringify(id));
            localStorage.setItem("selected", JSON.stringify(path));
            localStorage.setItem("editing", "true");
            localStorage.setItem("grove.locale", locale);
            Reflect.set(window, "grove", {
              invoke: Reflect.get(window, "invoke"),
              on: () => () => {},
            });
          },
          { id: session.id, path, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const editor = page.locator('.gc-file-host[aria-busy="false"]');
        await editor
          .locator(".view-line")
          .filter({ hasText: /h:inputText.*checkout\.email/u })
          .waitFor();
        return editor;
      }

      const ja = await browser.newPage({
        viewport: { width: 1360, height: 820 },
      });
      const jaEditor = await openView(ja, "ja");
      const opener = ja.getByRole("button", { name: "Facelets の EL 参照" });
      const panel = ja.getByRole("region", { name: "Facelets の EL 参照" });
      await opener.focus();
      await ja.keyboard.press("Enter");
      const setter = panel.getByRole("button", {
        name: /書込.*setEmail.*Checkout\.java/u,
      });
      await setter.waitFor();
      assert.equal(await setter.count(), 1);
      assert.equal(
        await panel.getByRole("button", { name: /読取.*getEmail/u }).count(),
        2,
      );
      if (screenshots) await ja.screenshot({ path: `${screenshots}-ja.png` });
      await ja.keyboard.press("Escape");
      assert(
        await opener.evaluate((button) => button === document.activeElement),
      );
      const line = jaEditor
        .locator(".view-line")
        .filter({ hasText: /h:inputText.*checkout\.email/u });
      await line.click();
      await ja.keyboard.press("End");
      await ja.keyboard.insertText("<!-- 未保存 -->");
      await opener.click();
      await setter.click();
      await panel
        .getByRole("alert")
        .getByText("編集中のファイルを保存してから、もう一度検索してください。")
        .waitFor();
      assert(await line.textContent().then((text) => text?.includes("未保存")));
      await ja.getByRole("button", { name: "保存", exact: true }).click();
      await ja.getByText("保存済み", { exact: true }).waitFor();
      const checkout = service.store.get(session.id).cwd;
      await writeFile(
        join(checkout, checkoutBeanPath),
        "// declaration moved\n" + beanWithOverloads,
      );
      await setter.click();
      const stale = panel.getByRole("alert").getByText(/再検索してください/u);
      await stale.waitFor();
      assert(
        await stale.evaluate((message) => {
          const bounds = message.getBoundingClientRect();
          const region = message.closest("section")!.getBoundingClientRect();
          return bounds.top >= region.top && bounds.bottom <= region.bottom;
        }),
        "移動できなかった理由をスクロールせずに読める",
      );
      if (screenshots)
        await ja.screenshot({ path: `${screenshots}-ja-stale.png` });
      await panel.getByRole("button", { name: "再検索" }).click();
      await setter.click();
      await jaEditor.locator(".monaco-editor.focused").waitFor();
      await ja.keyboard.insertText("/* 移動先 */ ");
      const moved = jaEditor
        .locator(".view-line")
        .filter({ hasText: "/* 移動先 */" });
      await moved.waitFor();
      assert.match(
        (await moved.innerText()).replaceAll("\u00a0", " "),
        /\/\* 移動先 \*\/ public void setEmail\(/u,
      );
      if (screenshots)
        await ja.screenshot({ path: `${screenshots}-ja-java.png` });
      await ja.keyboard.press("Control+z");
      await ja.close();

      const en = await browser.newPage({
        viewport: { width: 960, height: 680 },
      });
      const enEditor = await openView(en, "en");
      await en.getByRole("button", { name: "Facelets EL references" }).click();
      const enPanel = en.getByRole("region", {
        name: "Facelets EL references",
      });
      const overloads = enPanel.getByRole("button", {
        name: /Write.*setPriority/u,
      });
      await overloads.first().waitFor();
      assert.equal(await overloads.count(), 2);
      const labels = await overloads.allTextContents();
      assert.match(labels[0], /\(line 15, column 5\)/u);
      assert.match(labels[1], /\(line 15, column 47\)/u);
      const output = enPanel
        .getByRole("listitem")
        .filter({ hasText: "h:outputText" });
      const getter = output.getByRole("button", {
        name: /Read.*getEmail.*Checkout\.java/u,
      });
      await getter.waitFor();
      assert.equal(
        await output.getByRole("button", { name: /Write/u }).count(),
        0,
      );
      if (screenshots) await en.screenshot({ path: `${screenshots}-en.png` });
      await getter.click();
      await enEditor.locator(".monaco-editor.focused").waitFor();
      await en.keyboard.insertText("/* destination */ ");
      const selected = enEditor
        .locator(".view-line")
        .filter({ hasText: "/* destination */" });
      await selected.waitFor();
      assert.match(
        (await selected.innerText()).replaceAll("\u00a0", " "),
        /\/\* destination \*\/ public String getEmail\(/u,
      );
      await en.keyboard.press("Control+z");
      const overloadPage = await browser.newPage({
        viewport: { width: 960, height: 680 },
      });
      const overloadEditor = await openView(overloadPage, "en");
      await overloadPage
        .getByRole("button", { name: "Facelets EL references" })
        .click();
      const selectedSetter = overloadPage
        .getByRole("region", { name: "Facelets EL references" })
        .getByRole("button", { name: /Write.*setPriority.*column 47/u });
      await selectedSetter.scrollIntoViewIfNeeded();
      if (screenshots)
        await overloadPage.screenshot({
          path: `${screenshots}-en-overloads.png`,
        });
      await selectedSetter.click();
      await overloadEditor.locator(".monaco-editor.focused").waitFor();
      await overloadPage.keyboard.insertText("/* selected */ ");
      const selectedOverload = overloadEditor
        .locator(".view-line")
        .filter({ hasText: "/* selected */" });
      await selectedOverload.waitFor();
      assert.match(
        (await selectedOverload.innerText()).replaceAll("\u00a0", " "),
        /setPriority\(Integer value\) \{\} \/\* selected \*\/ public void setPriority\(String value\)/u,
      );

      const deepPage = await browser.newPage();
      await openView(deepPage, "en", deepViewPath);
      await deepPage
        .getByRole("button", { name: "Facelets EL references" })
        .click();
      await deepPage
        .getByText("The XHTML has too many levels of nested elements.", {
          exact: true,
        })
        .waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await browser?.close();
      await service.shutdown();
      if (previousWorktrees === undefined) delete process.env.ADE_WORKTREES;
      else process.env.ADE_WORKTREES = previousWorktrees;
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
