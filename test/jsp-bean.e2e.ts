import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { Browser, Page } from "playwright";
import type { WorktreeLocation } from "../src/modules/editor/location.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const module = "order-fulfilment";
const javaPackage = "jp.example.order.fulfilment.delivery";
const webapp = `${module}/src/main/webapp`;
const java = `${module}/src/main/java/${javaPackage.replaceAll(".", "/")}`;
const orderPath = `${java}/ShipmentOrder.java`;
const summaryPath = `${java}/ShipmentSummary.java`;
const orderName = `${javaPackage}.ShipmentOrder`;
const summaryName = `${javaPackage}.ShipmentSummary`;
const order = `package ${javaPackage};
public class ShipmentOrder {}
`;
const summary = `package ${javaPackage};
public interface ShipmentSummary {}
`;
const jspPath = `${webapp}/WEB-INF/views/order.jsp`;
const pageLine = `<jsp:useBean id="shipment" class="${orderName}"/>`;
const jsp = `<%@ page pageEncoding="UTF-8" %>
<!doctype html>
<html lang="ja">
<head><title>配送状況の確認</title></head>
<body>
${pageLine}
<h1>配送状況</h1>
</body>
</html>
`;
const jspxPath = `${webapp}/WEB-INF/views/summary.jspx`;
const documentLine = `<page:useBean id="summary" type="${summaryName}"/>`;
const jspx = `<?xml version="1.0" encoding="UTF-8"?>
<page:root xmlns:page="http://java.sun.com/JSP/Page" version="4.0">
<main>
${documentLine}
<h1>Shipment summary</h1>
</main>
</page:root>
`;

test(
  "JSP と JSPX の Bean 宣言へ移動し、未保存の編集と古い候補を保護する",
  { skip: !jdkCompilerAvailable(), timeout: 65_000 },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-jsp-bean-browser-"));
    const repository = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "profile.sqlite"), () => {});
    let browser: Browser | undefined;
    try {
      for (const [path, text] of [
        [jspPath, jsp],
        [jspxPath, jspx],
        [orderPath, order],
        [summaryPath, summary],
        [
          `catalog/src/main/java/${javaPackage.replaceAll(".", "/")}/ShipmentOrder.java`,
          order,
        ],
      ]) {
        await mkdir(dirname(join(repository, path)), { recursive: true });
        await writeFile(join(repository, path), text);
      }
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      const session = await service.create(repository, "配送画面");
      const checkout = service.store.get(session.id).cwd;
      browser = await launchChromium();
      const errors: string[] = [];
      const screenshots = process.env.GROVE_JSP_BEAN_SCREENSHOTS;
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
      let lastLocation: WorktreeLocation | undefined;
      async function openPage(
        locale: "ja" | "en",
        path: string,
        width: number,
      ) {
        assert(browser);
        const page = await browser.newPage({
          viewport: { width, height: 820 },
        });
        page.setDefaultTimeout(10_000);
        page.on("pageerror", (error) => errors.push(error.message));
        await page.exposeFunction(
          "invoke",
          (method: string, ...args: unknown[]) => {
            if (method === "readWorktreeLocation")
              lastLocation = args[0] as WorktreeLocation;
            return dispatchDesktopRequest(handlers, method, args);
          },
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
        return page;
      }
      const editor = (page: Page) =>
        page.locator('.gc-file-host[aria-busy="false"]');
      const editorLine = (page: Page, text: string) =>
        editor(page).locator(".view-line").filter({ hasText: text });
      async function placeCursor(page: Page, line: string, name: string) {
        await editorLine(page, name).click();
        await page.keyboard.press("Home");
        for (let index = 0; index <= line.indexOf(name); index++)
          await page.keyboard.press("ArrowRight");
      }

      const ja = await openPage("ja", jspPath, 1360);
      const title = "JSP の Bean 宣言を探す";
      const search = ja.getByRole("button", { name: title, exact: true });
      const panel = ja.getByRole("region", { name: title });
      const candidate = panel.getByRole("button", {
        name: `Java 宣言を開く ${orderPath}`,
      });
      await placeCursor(ja, pageLine, orderName);
      await ja.keyboard.insertText("未保存");
      await editorLine(ja, "未保存").waitFor();
      assert.equal(await search.isDisabled(), true);
      assert.equal(await readFile(join(checkout, jspPath), "utf8"), jsp);
      await ja.keyboard.press("Control+z");
      await search.focus();
      await ja.keyboard.press("Enter");
      await candidate.waitFor();
      assert(
        await candidate.evaluate((button) => button === document.activeElement),
      );
      if (screenshots) await ja.screenshot({ path: `${screenshots}-ja.png` });
      const changed = order.replace("public class", "\npublic class");
      await writeFile(join(checkout, orderPath), changed);
      await ja.keyboard.press("Enter");
      await panel
        .getByRole("alert")
        .getByText(/再検索/)
        .waitFor();
      await editorLine(ja, orderName).waitFor();
      if (screenshots)
        await ja.screenshot({ path: `${screenshots}-stale-ja.png` });
      await ja.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      await editor(ja).locator(".monaco-editor.focused").waitFor();
      await search.click();
      await candidate.click();
      await editorLine(ja, "public class ShipmentOrder").waitFor();
      assert.equal(lastLocation?.path, orderPath);
      assert.equal(lastLocation?.line, 3);
      await editor(ja).locator(".monaco-editor.focused").waitFor();
      if (screenshots)
        await ja.screenshot({ path: `${screenshots}-opened-ja.png` });

      const en = await openPage("en", jspxPath, 940);
      const englishTitle = "Find JSP bean declaration";
      await placeCursor(en, documentLine, summaryName);
      await en.getByRole("button", { name: "Actions for this file" }).click();
      await en
        .getByRole("searchbox", { name: "Search file actions" })
        .fill("jsp bean");
      if (screenshots)
        await en.screenshot({ path: `${screenshots}-actions-en.png` });
      await en.getByRole("button", { name: englishTitle, exact: true }).click();
      const englishTarget = en
        .getByRole("region", { name: englishTitle })
        .getByRole("button", { name: `Open Java declaration ${summaryPath}` });
      await englishTarget.waitFor();
      assert(
        await englishTarget.evaluate((button) => {
          const range = document.createRange();
          range.selectNodeContents(button);
          const bounds = button.getBoundingClientRect();
          return [...range.getClientRects()].every(
            (line) => line.right <= bounds.right + 1,
          );
        }),
        "狭い画面でも Java のパスが候補の内側に収まる",
      );
      if (screenshots) await en.screenshot({ path: `${screenshots}-en.png` });
      await en.keyboard.press("Enter");
      await editorLine(en, "public interface ShipmentSummary").waitFor();
      assert.equal(lastLocation?.path, summaryPath);
      assert.equal(lastLocation?.line, 2);
      if (screenshots)
        await en.screenshot({ path: `${screenshots}-opened-en.png` });
      assert.deepEqual(errors, []);
    } finally {
      await browser?.close();
      await service.shutdown();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
