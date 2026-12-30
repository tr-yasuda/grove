import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { Browser, Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const root = "orders/src/main/webapp";
const sourcePath = `${root}/views/order.jsp`;
const targetPath = `${root}/WEB-INF/parts/header.jspf`;
const reference = "../WEB-INF/parts/header.jspf";
const usageLine = `<%@ include file="${reference}" %>`;
const source = `<%@ page pageEncoding="UTF-8" %>
<!doctype html>
<html lang="ja">
<head><title>注文の確認</title></head>
<body>
${usageLine}
<main>この注文の内容を確認してください。</main>
</body>
</html>
`;
const target = "<header>注文ヘッダー</header>\n<nav>注文一覧</nav>\n";
const xmlPath = `${root}/views/summary.jspx`;
const htmlReference = "/WEB-INF/parts/order-summary.html";
const htmlPath = `${root}${htmlReference}`;
const xmlUsage = `<page:directive.include file="${htmlReference}"/>`;
const xmlSource = `<?xml version="1.0" encoding="UTF-8"?>
<page:root xmlns:page="http://java.sun.com/JSP/Page" version="4.0">
<main>
<h1>Order summary</h1>
${xmlUsage}
</main>
</page:root>
`;
const html = "<section>Order summary details</section>\n";

test(
  "Chromium で JSP と JSPX の断片を開き、ファイルの変更やセッション切り替えに追従する",
  { timeout: 60_000 },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-jsp-include-"));
    const repository = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "profile.sqlite"), () => {});
    let browser: Browser | undefined;
    try {
      for (const [path, text] of [
        [sourcePath, source],
        [targetPath, target],
        [xmlPath, xmlSource],
        [htmlPath, html],
        [
          "other/src/main/webapp/WEB-INF/parts/order-summary.html",
          "<section>Other module</section>",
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
      const session = await service.create(repository, "注文画面");
      await service.create(repository, "別の注文画面");
      const checkout = service.store.get(session.id).cwd;
      browser = await launchChromium();
      const errors: string[] = [];
      const screenshots = process.env.GROVE_JSP_SCREENSHOTS;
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
      let lastLocation: unknown[] | undefined;
      let holdLocation:
        | { started: () => void; release: Promise<void>; returned: () => void }
        | undefined;
      async function openPage(
        locale: "ja" | "en",
        path: string,
        width: number,
      ) {
        assert(browser);
        const page = await browser.newPage({
          viewport: { width, height: 820 },
        });
        page.setDefaultTimeout(6_000);
        page.on("pageerror", (error) => errors.push(error.message));
        await page.exposeFunction(
          "invoke",
          async (method: string, ...args: unknown[]) => {
            if (method === "readWorktreeLocation") lastLocation = args;
            const reply = await dispatchDesktopRequest(handlers, method, args);
            if (method === "readWorktreeLocation" && holdLocation) {
              const pending = holdLocation;
              holdLocation = undefined;
              pending.started();
              await pending.release;
              pending.returned();
            }
            return reply;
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
      async function placeCursor(page: Page, line: string, value: string) {
        await editorLine(page, value).click();
        await page.keyboard.press("Home");
        for (let index = 0; index <= line.indexOf(value); index++)
          await page.keyboard.press("ArrowRight");
      }

      const ja = await openPage("ja", sourcePath, 1360);
      const title = "JSP のインクルード先を探す";
      const search = ja.getByRole("button", { name: title, exact: true });
      const panel = ja.getByRole("region", { name: title });
      const result = panel.getByRole("button", {
        name: `ファイルを開く ${targetPath}`,
      });
      await placeCursor(ja, usageLine, reference);
      await ja.keyboard.insertText("下書き");
      await editorLine(ja, "下書き").waitFor();
      assert.equal(await search.isDisabled(), true);
      assert.equal(await readFile(join(checkout, sourcePath), "utf8"), source);
      await ja.keyboard.press("Control+z");
      await search.focus();
      await ja.keyboard.press("Enter");
      await result.waitFor();
      assert(
        await result.evaluate((button) => button === document.activeElement),
      );
      if (screenshots) await ja.screenshot({ path: `${screenshots}-ja.png` });

      await writeFile(
        join(checkout, targetPath),
        "<header>更新した注文ヘッダー</header>\n",
      );
      await ja.keyboard.press("Enter");
      await panel
        .getByRole("alert")
        .getByText(/再検索/)
        .waitFor();
      await editorLine(ja, usageLine).waitFor();
      await ja.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      await editor(ja).locator(".monaco-editor.focused").waitFor();

      await search.click();
      await result.waitFor();
      await writeFile(
        join(checkout, sourcePath),
        source.replace("header.jspf", "different.jspf"),
      );
      await result.click();
      await panel
        .getByRole("alert")
        .getByText(/再検索/)
        .waitFor();
      await editorLine(ja, usageLine).waitFor();
      await ja.keyboard.press("Escape");
      await search.click();
      await panel.getByText(/参照元が変わりました/).waitFor();
      await writeFile(join(checkout, sourcePath), source);
      await ja.keyboard.press("Escape");
      await search.click();
      await result.waitFor();
      await rm(join(checkout, targetPath));
      await result.click();
      await panel.getByRole("alert").waitFor();
      await editorLine(ja, usageLine).waitFor();
      await writeFile(join(checkout, targetPath), target);
      await ja.keyboard.press("Escape");
      await search.click();
      await result.waitFor();
      const deployment = join(checkout, root, "WEB-INF/web.xml");
      await writeFile(
        deployment,
        '<web-app xmlns="https://jakarta.ee/xml/ns/jakartaee" version="6.1"/>',
      );
      await result.click();
      await panel
        .getByRole("alert")
        .getByText(/再検索/)
        .waitFor();
      await editorLine(ja, usageLine).waitFor();
      await rm(deployment);
      await ja.keyboard.press("Escape");
      await search.click();
      await result.waitFor();
      await ja.keyboard.press("Enter");
      await editorLine(ja, "注文ヘッダー").waitFor();
      await editor(ja).locator(".monaco-editor.focused").waitFor();
      if (screenshots)
        await ja.screenshot({ path: `${screenshots}-opened-ja.png` });

      const en = await openPage("en", xmlPath, 940);
      const englishTitle = "Find JSP include";
      const englishSearch = en.getByRole("button", {
        name: englishTitle,
        exact: true,
      });
      const englishPanel = en.getByRole("region", { name: englishTitle });
      const englishTarget = englishPanel.getByRole("button", {
        name: `Open file ${htmlPath}`,
      });
      await placeCursor(en, xmlUsage, htmlReference);
      await englishSearch.click();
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
        "狭い画面でもパスが候補の内側に収まる",
      );
      if (screenshots) await en.screenshot({ path: `${screenshots}-en.png` });

      const started = deferred<void>();
      const release = deferred<void>();
      const returned = deferred<void>();
      holdLocation = {
        started: started.resolve,
        release: release.promise,
        returned: returned.resolve,
      };
      await en.keyboard.press("Enter");
      await started.promise;
      const sessionList = en.getByRole("region", { name: "Session list" });
      const otherSession = sessionList.getByRole("button", {
        name: /別の注文画面/,
      });
      await otherSession.click();
      await en.waitForFunction(
        (name) =>
          document
            .querySelector('button[aria-current="true"]')
            ?.textContent?.includes(name),
        "別の注文画面",
      );
      await englishPanel.waitFor({ state: "detached" });
      release.resolve();
      await returned.promise;
      // A subsequent renderer round trip observes the session after the delayed reply.
      await en.evaluate(async () => Reflect.get(window, "invoke")("list"));
      assert.equal(await otherSession.getAttribute("aria-current"), "true");
      assert.equal(await editorLine(en, "Order summary details").count(), 0);

      const reopened = await openPage("en", xmlPath, 940);
      await placeCursor(reopened, xmlUsage, htmlReference);
      await reopened
        .getByRole("button", { name: "Actions for this file" })
        .click();
      const filter = reopened.getByRole("searchbox", {
        name: "Search file actions",
      });
      await filter.fill("Thymeleaf");
      await reopened.getByText("No matching actions.").waitFor();
      await filter.fill("JSP");
      await reopened
        .getByRole("button", { name: englishTitle, exact: true })
        .click();
      await reopened
        .getByRole("region", { name: englishTitle })
        .getByRole("button", { name: `Open file ${htmlPath}` })
        .click();
      await editorLine(reopened, "Order summary details").waitFor();
      if (screenshots)
        await reopened.screenshot({ path: `${screenshots}-opened-en.png` });
      assert.deepEqual(errors, []);
      assert(lastLocation);
      assert(
        await dispatchDesktopRequest(
          handlers,
          "readWorktreeLocation",
          lastLocation,
        ),
      );
      await service.api.archive(session.id, true);
      assert.equal(
        await dispatchDesktopRequest(
          handlers,
          "readWorktreeLocation",
          lastLocation,
        ),
        undefined,
      );
    } finally {
      await browser?.close();
      await service.shutdown();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
