import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Locator } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const requestPath = "orders.http";
const requestSource = "GET http://127.0.0.1:3000/orders";

async function assertWithinPanel(control: Locator) {
  assert(
    await control.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const panel = element.closest("section")?.getBoundingClientRect();
      return (
        !!panel && bounds.top >= panel.top && bounds.bottom <= panel.bottom
      );
    }),
    "モックの操作がスクロール領域の外にあります。",
  );
}

test("同じモック URL から .http で成功と障害の JSON を受け取り、停止と再起動を試す", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-http-mock-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  try {
    await mkdir(repository);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    await writeFile(join(repository, requestPath), requestSource + "\n");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const orders = await service.api.create(repository, "注文API");
    const catalog = await service.api.create(repository, "Catalog API");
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
    const browser = await launchChromium();
    try {
      const errors: string[] = [];
      const screenshots = process.env.GROVE_HTTP_MOCK_SCREENSHOTS;
      async function openPage(id: string, locale: "ja" | "en", width: number) {
        const page = await browser.newPage({
          viewport: { width, height: 810 },
        });
        page.setDefaultTimeout(7_000);
        page.on("pageerror", (error) => errors.push(error.message));
        await page.exposeFunction(
          "invoke",
          (method: string, ...args: unknown[]) =>
            dispatchDesktopRequest(handlers, method, args),
        );
        await page.addInitScript(
          ({ id, path, locale }) => {
            localStorage.setItem("current", JSON.stringify(id));
            localStorage.setItem("editing", "true");
            localStorage.setItem("selected", JSON.stringify(path));
            localStorage.setItem("grove.locale", locale);
            window.grove = { invoke: window.invoke, on: () => () => {} };
          },
          { id, path: requestPath, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
        return page;
      }

      const page = await openPage(orders.id, "ja", 1320);
      const editor = page.locator('.gc-file-host[aria-busy="false"]');
      const launcher = page.getByRole("button", {
        name: "ローカル API モック",
        exact: true,
      });
      const mock = page.getByRole("region", {
        name: "ローカル API モック",
        exact: true,
      });
      const urlField = mock.getByRole("textbox", {
        name: "モック URL",
        exact: true,
      });
      const jsonField = mock.getByRole("textbox", {
        name: "JSON 本文",
        exact: true,
      });
      const body = '{"orders":["ペン"]}';
      const failedBody = '{"error":"maintenance"}';

      await launcher.press("Enter");
      assert(
        await mock.evaluate((section) => section === document.activeElement),
      );
      await mock
        .getByRole("textbox", { name: "パス", exact: true })
        .fill("/orders");
      await jsonField.fill(body);
      await mock
        .getByRole("button", { name: "起動する", exact: true })
        .press("Enter");
      const url = await urlField.inputValue();
      assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/orders$/);

      await page
        .context()
        .grantPermissions(["clipboard-read", "clipboard-write"]);
      await mock
        .getByRole("button", { name: "URL をコピー", exact: true })
        .click();
      await mock.getByText(/URL をコピーしました/).waitFor();
      assert.equal(
        await page.evaluate(() => navigator.clipboard.readText()),
        url,
      );
      const modifier = process.platform === "darwin" ? "Meta" : "Control";
      await page.keyboard.press("Escape");
      await mock.waitFor({ state: "hidden" });
      assert(
        await launcher.evaluate((button) => button === document.activeElement),
      );
      await editor.locator(".view-line").getByText(requestSource).click();
      await page.keyboard.press("Home");
      await page.keyboard.press("Shift+End");
      await page.keyboard.insertText("GET ");
      await page.keyboard.press(`${modifier}+v`);

      const previewButton = page.getByRole("button", {
        name: "HTTP リクエスト",
        exact: true,
      });
      const request = page.getByRole("region", {
        name: "HTTP リクエスト",
        exact: true,
      });
      async function sendRequest() {
        await previewButton.click();
        await request.getByText(`GET ${url}`, { exact: true }).waitFor();
        await request
          .getByRole("button", { name: "1件を送信", exact: true })
          .click();
      }
      await sendRequest();
      await request.getByText("HTTP 200", { exact: true }).waitFor();
      await request.getByText(body, { exact: true }).waitFor();

      await launcher.click();
      const status = mock.getByRole("spinbutton", {
        name: "ステータス",
        exact: true,
      });
      await status.fill("503");
      await jsonField.fill("{ broken");
      const update = mock.getByRole("button", {
        name: "応答を更新",
        exact: true,
      });
      await update.click();
      await mock
        .getByRole("alert")
        .filter({ hasText: /有効な JSON/ })
        .waitFor();
      const runningStatus = mock
        .getByRole("status")
        .filter({ hasText: "実行中" });
      assert.equal(await runningStatus.innerText(), "実行中 · HTTP 200");
      await mock.getByText("URL をコピーしました", { exact: true }).waitFor();
      if (screenshots)
        await page.screenshot({ path: `${screenshots}-ja-copy.png` });
      await jsonField.fill(failedBody);
      await update.click();
      await mock.getByText("実行中 · HTTP 503", { exact: true }).waitFor();
      assert.equal(await urlField.inputValue(), url);
      await mock
        .getByText("URL をコピーしました", { exact: true })
        .waitFor({ state: "hidden" });
      await mock
        .getByRole("button", { name: "状態を確認", exact: true })
        .click();
      await mock.getByText("実行中 · HTTP 503", { exact: true }).waitFor();
      await assertWithinPanel(
        mock.getByText("実行中 · HTTP 503", { exact: true }),
      );
      await assertWithinPanel(
        mock.getByRole("button", { name: "停止する", exact: true }),
      );
      await assertWithinPanel(urlField);
      await assertWithinPanel(mock.getByText("GET", { exact: true }));
      if (screenshots) await page.screenshot({ path: `${screenshots}-ja.png` });
      await sendRequest();
      await request.getByText("HTTP 503", { exact: true }).waitFor();
      await request.getByText(failedBody, { exact: true }).waitFor();

      const english = await openPage(catalog.id, "en", 760);
      await english
        .getByRole("button", { name: "Local API mock", exact: true })
        .click();
      const catalogMock = english.getByRole("region", {
        name: "Local API mock",
      });
      const method = catalogMock.getByRole("combobox", {
        name: "Method",
        exact: true,
      });
      await method.selectOption("OPTIONS");
      const methodBounds = await method.boundingBox();
      assert(
        methodBounds && methodBounds.width >= 84,
        "メソッドの選択欄に OPTIONS が表示できません。",
      );
      if (screenshots)
        await english.screenshot({ path: `${screenshots}-en-config.png` });
      await method.selectOption("GET");
      await catalogMock
        .getByRole("button", { name: "Start mock", exact: true })
        .click();
      const catalogUrl = await catalogMock
        .getByRole("textbox", { name: "Mock URL" })
        .inputValue();
      assert.notEqual(new URL(url).origin, new URL(catalogUrl).origin);
      await assertWithinPanel(
        catalogMock.getByText("Running · HTTP 200", { exact: true }),
      );
      await assertWithinPanel(
        catalogMock.getByRole("button", { name: "Stop mock", exact: true }),
      );
      await assertWithinPanel(
        catalogMock.getByRole("textbox", { name: "Mock URL" }),
      );
      await assertWithinPanel(catalogMock.getByText("GET", { exact: true }));
      if (screenshots)
        await english.screenshot({ path: `${screenshots}-en.png` });

      await launcher.click();
      assert.equal(await urlField.inputValue(), url);
      await Promise.all([
        page.waitForEvent("dialog").then(async (confirm) => {
          assert.match(confirm.message(), /未保存の変更があります/);
          await confirm.accept();
        }),
        page.getByRole("button", { name: /^Catalog API/ }).click(),
      ]);
      await page.getByRole("button", { name: "ファイル", exact: true }).click();
      await page.getByTitle(requestPath, { exact: true }).click();
      await editor.waitFor();
      await launcher.click();
      assert.equal(await urlField.inputValue(), catalogUrl);
      await mock.getByText("実行中 · HTTP 200", { exact: true }).waitFor();

      await page.getByRole("button", { name: /^注文API/ }).click();
      await page.getByRole("button", { name: "ファイル", exact: true }).click();
      await page.getByTitle(requestPath, { exact: true }).click();
      await editor.waitFor();
      await page
        .getByRole("button", { name: "下書きを復元", exact: true })
        .click();
      await editor.locator(".view-line").getByText(`GET ${url}`).click();
      await launcher.click();
      assert.equal(await urlField.inputValue(), url);
      await mock.getByRole("button", { name: "停止する", exact: true }).click();
      await mock.getByText("停止中", { exact: true }).waitFor();
      await sendRequest();
      await request
        .getByRole("alert")
        .filter({ hasText: /応答を受信できませんでした/ })
        .waitFor();
      assert.deepEqual(await (await fetch(catalogUrl)).json(), { ok: true });

      await launcher.click();
      await mock.getByRole("button", { name: "起動する", exact: true }).click();
      const restartedUrl = await urlField.inputValue();
      assert.equal(new URL(restartedUrl).pathname, "/orders");
      assert.deepEqual(await (await fetch(restartedUrl)).json(), {
        error: "maintenance",
      });
      assert.equal(
        await readFile(join(orders.cwd, requestPath), "utf8"),
        requestSource + "\n",
      );
      assert.equal(
        await readFile(join(catalog.cwd, requestPath), "utf8"),
        requestSource + "\n",
      );
      await english.bringToFront();
      await english.evaluate(() => {
        let firstCopy = true;
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText: () => {
              const denied = new DOMException("Denied", "NotAllowedError");
              if (!firstCopy) return Promise.reject(denied);
              firstCopy = false;
              return new Promise<void>((_resolve, reject) => {
                window.addEventListener(
                  "test-reject-copy",
                  () => reject(denied),
                  { once: true },
                );
              });
            },
          },
        });
      });
      const copyUrl = catalogMock.getByRole("button", {
        name: "Copy URL",
        exact: true,
      });
      const checkStatus = catalogMock.getByRole("button", {
        name: "Check status",
        exact: true,
      });
      const nextField = catalogMock.getByRole("textbox", {
        name: "Path",
        exact: true,
      });
      await copyUrl.press("Enter");
      await english.keyboard.press("Tab");
      assert(
        await nextField.evaluate((field) => field === document.activeElement),
      );
      const checkStatusBounds = await checkStatus.boundingBox();
      assert(checkStatusBounds);
      await english.evaluate(() =>
        window.dispatchEvent(new Event("test-reject-copy")),
      );
      const copyFailure = catalogMock.getByText(
        "Couldn't copy. Press the copy button again.",
      );
      await copyFailure.waitFor();
      assert(
        await nextField.evaluate((field) => field === document.activeElement),
      );
      assert.deepEqual(await checkStatus.boundingBox(), checkStatusBounds);
      if (screenshots)
        await english.screenshot({ path: `${screenshots}-en-copy-failed.png` });
      const dismissCopyFailure = catalogMock.getByRole("button", {
        name: "Dismiss copy failure notification",
      });
      await english.keyboard.press("Shift+Tab");
      assert(
        await dismissCopyFailure.evaluate(
          (button) => button === document.activeElement,
        ),
      );
      await english.keyboard.press("Enter");
      await copyFailure.waitFor({ state: "detached" });
      assert(
        await copyUrl.evaluate((button) => button === document.activeElement),
      );

      await copyUrl.click();
      await catalogMock
        .getByText("Press Ctrl/Cmd+C to copy selected text.")
        .waitFor();
      const selectionAnnouncement = catalogMock.getByText(
        "The URL is selected.",
        { exact: true },
      );
      await selectionAnnouncement.waitFor({ state: "attached" });
      service.api.archive(catalog.id, true);
      await checkStatus.hover();
      await english.mouse.down();
      await selectionAnnouncement.waitFor({ state: "detached" });
      await english.mouse.up();
      await catalogMock
        .getByText("Restore the archived session to start a mock.", {
          exact: true,
        })
        .waitFor();
      assert.equal(
        await catalogMock.getByRole("textbox", { name: "Mock URL" }).count(),
        0,
      );
      assert.equal(
        await catalogMock.getByRole("button", { name: "Start mock" }).count(),
        0,
      );
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  } finally {
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
