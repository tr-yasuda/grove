import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const javaFile = "ProductsClient.java";
const requestFile = "requests.http";
const source = `import org.springframework.cloud.openfeign.FeignClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;

@FeignClient(name = "products", path = "catalog/", url = "https://products.example.invalid")
interface ProductsClient {
  @GetMapping("/from-disk/{id}")
  String find(@PathVariable("id") String id, @RequestParam("q") String q);

  @GetMapping
  String atBase();

  @GetMapping("/")
  String atRoot();
}
`;
const labels = {
  ja: {
    title: "OpenFeign の HTTP 下書き",
    operation: "クライアントメソッド",
    option: "GET /catalog/from-buffer%7Cv2/{id}（9 行）",
    path: "パス id",
    query: "クエリ q",
    emptyQuery: "q に空文字を使う",
    declaration: "宣言へ移動",
    copy: "下書きをコピー",
    base: "ローカルサーバー URL",
    draft: ".http 下書き",
  },
  en: {
    title: "OpenFeign HTTP drafts",
    operation: "Client method",
    option: "GET /catalog/from-buffer%7Cv2/{id} (line 9)",
    path: "Path id",
    query: "Query q",
    emptyQuery: "Use an empty value for q",
    declaration: "Go to declaration",
    copy: "Copy draft",
    base: "Local server URL",
    draft: ".http draft",
  },
};

test(
  "未保存の OpenFeign クライアントからローカル用の HTTP 下書きを作り、貼り付けたリクエストを一度送る",
  {
    timeout: 90_000,
    skip: jdkCompilerAvailable()
      ? false
      : "JDK 17 以降の jdk.compiler が必要です。",
  },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-openfeign-browser-"));
    const repository = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    const received: [string | undefined, string | undefined][] = [];
    const server = createServer((request, response) => {
      received.push([request.method, request.url]);
      response.end("product route reached");
    });
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      assert(address && typeof address !== "string");
      const origin = `http://127.0.0.1:${address.port}`;
      const originalRequest = `GET ${origin}/existing`;
      await mkdir(repository);
      await writeFile(join(repository, javaFile), source);
      await writeFile(join(repository, requestFile), originalRequest);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "OpenFeign client");
      const session = await service.create(repository, "OpenFeign");
      const browser = await launchChromium();
      try {
        const errors: string[] = [];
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

        async function openDraft(page: Page, locale: keyof typeof labels) {
          const text = labels[locale];
          page.setDefaultTimeout(14_000);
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
            { id: session.id, path: javaFile, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          const editor = page.locator('.gc-file-host[aria-busy="false"]');
          async function changePath(previous: string, next: string) {
            await editor.locator(".view-line").getByText(previous).click();
            await page.keyboard.press("Home");
            await page.keyboard.press("Home");
            await page.keyboard.press("Shift+End");
            await page.keyboard.insertText(`  @GetMapping("${next}")`);
          }
          await changePath("/from-disk/{id}", "/from-buffer|v2/{id}");
          const opener = page.getByRole("button", { name: text.title });
          const actions = page.getByRole("button", {
            name:
              locale === "ja" ? "このファイルの操作" : "Actions for this file",
            exact: true,
          });
          await actions.click();
          const search = page.getByRole("searchbox", {
            name:
              locale === "ja" ? "ファイルの操作を検索" : "Search file actions",
          });
          const mvc = page.getByRole("button", { name: /Spring MVC/ });
          await search.fill(labels[locale === "ja" ? "en" : "ja"].title);
          await opener.waitFor();
          await mvc.waitFor({ state: "hidden" });
          await opener.press("Enter");
          const panel = page.getByRole("region", { name: text.title });
          await panel.waitFor();
          await search.fill("Spring MVC");
          await mvc.waitFor();
          await opener.waitFor({ state: "hidden" });
          await panel.press("Escape");
          await panel.waitFor({ state: "hidden" });
          assert(
            await search.evaluate((input) => input === document.activeElement),
          );
          await actions.click();
          await opener.click();
          const select = panel.getByRole("combobox", { name: text.operation });
          await select.selectOption({ label: text.option });
          await panel.getByRole("button", { name: text.declaration }).click();
          const monaco = editor.locator(".monaco-editor");
          assert(
            await monaco.evaluate((pane) =>
              pane.contains(document.activeElement),
            ),
          );
          const declaration = await monaco
            .locator(".view-line")
            .filter({ hasText: "String find" })
            .boundingBox();
          const caret = await monaco
            .locator(".cursors-layer .cursor")
            .first()
            .boundingBox();
          assert(
            declaration &&
              caret &&
              caret.y >= declaration.y &&
              caret.y < declaration.y + declaration.height,
            "宣言行にカーソルが表示されていません。",
          );
          const base = panel.getByRole("textbox", { name: text.base });
          assert.equal(await base.inputValue(), "");
          const pathInput = panel.getByRole("textbox", { name: text.path });
          const draft = panel.getByRole("textbox", { name: text.draft });
          await pathInput.fill("a/b");
          const query = panel.getByRole("textbox", { name: text.query });
          await query.fill("q/r");
          await base.fill("https://products.example.invalid");
          assert.equal(await draft.count(), 0);
          await base.fill(`${origin}/local/`);
          await pathInput.fill("a/../b");
          assert.equal(await draft.count(), 0);
          await pathInput.fill("a%2F%2E%2E%2Fb");
          assert.equal(await draft.count(), 0);
          await pathInput.fill("a%2Fb");
          const request = `GET ${origin}/local/catalog/from-buffer%7Cv2/a/b`;
          assert.equal(await draft.inputValue(), `${request}?q=q/r`);
          const emptyQuery = panel.getByRole("checkbox", {
            name: text.emptyQuery,
          });
          await emptyQuery.check();
          assert.equal(await draft.inputValue(), `${request}?q`);
          await emptyQuery.uncheck();
          await query.fill("red%20blue");
          const expected = `${request}?q=red%20blue`;
          assert.equal(await draft.inputValue(), expected);
          const screenshots = process.env.GROVE_OPENFEIGN_SCREENSHOTS;
          if (screenshots)
            await page.screenshot({ path: `${screenshots}-${locale}.png` });
          if (locale === "en") {
            const copy = panel.getByRole("button", { name: text.copy });
            await copy.scrollIntoViewIfNeeded();
            assert(
              await copy.evaluate((button) => {
                const bounds = button.getBoundingClientRect();
                const section = button
                  .closest("section")
                  ?.getBoundingClientRect();
                return (
                  section !== undefined &&
                  bounds.top >= section.top &&
                  bounds.bottom <= section.bottom
                );
              }),
            );
            if (screenshots)
              await page.screenshot({ path: `${screenshots}-en-draft.png` });
          }
          assert.equal(await service.api.read(session.id, javaFile), source);
          return { editor, opener, panel, expected, changePath };
        }

        const page = await browser.newPage({
          viewport: { width: 1320, height: 780 },
        });
        const { editor, opener, panel, expected } = await openDraft(page, "ja");
        assert.deepEqual(received, []);
        await panel.getByRole("button", { name: "下書きをコピー" }).click();
        const status = panel.getByRole("status").filter({ hasText: /\S/ });
        await status.waitFor();
        const modifier = process.platform === "darwin" ? "Meta" : "Control";
        if ((await status.innerText()).includes("選択"))
          await page.keyboard.press(`${modifier}+c`);
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "detached" });
        assert(
          await opener.evaluate((button) => button === document.activeElement),
        );
        await page
          .getByRole("button", { name: "ファイル", exact: true })
          .click();
        const cancelDialog = new AbortController();
        try {
          const [message] = await Promise.all([
            page
              .waitForEvent("dialog", { signal: cancelDialog.signal })
              .then(async (dialog) => {
                await dialog.accept();
                return dialog.message();
              }),
            page.getByTitle(requestFile, { exact: true }).click(),
          ]);
          assert.match(message, /未保存の変更/);
        } finally {
          cancelDialog.abort();
        }
        await editor.locator(".view-line").getByText(originalRequest).click();
        await page.keyboard.press(`${modifier}+End`);
        await page.keyboard.press("Enter");
        await page.keyboard.insertText("###");
        await page.keyboard.press("Enter");
        await page.keyboard.press(`${modifier}+v`);
        await editor.locator(".view-line").getByText(expected).waitFor();
        await page.getByRole("button", { name: "HTTP リクエスト" }).click();
        const preview = page.getByRole("region", { name: "HTTP リクエスト" });
        await preview.getByText(expected, { exact: true }).waitFor();
        assert.deepEqual(received, []);
        await preview.getByRole("button", { name: "1件を送信" }).click();
        await preview.getByText("HTTP 200", { exact: true }).waitFor();
        await page.close();

        const english = await browser.newPage({
          viewport: { width: 960, height: 680 },
        });
        const englishDraft = await openDraft(english, "en");
        const englishMethods = englishDraft.panel.getByRole("combobox", {
          name: labels.en.operation,
        });
        const englishRequest = englishDraft.panel.getByRole("textbox", {
          name: labels.en.draft,
        });
        await englishMethods.selectOption({ label: "GET /catalog (line 12)" });
        assert.equal(
          await englishRequest.inputValue(),
          `GET ${origin}/local/catalog`,
        );
        await englishMethods.selectOption({ label: "GET /catalog/ (line 15)" });
        assert.equal(
          await englishRequest.inputValue(),
          `GET ${origin}/local/catalog/`,
        );
        await englishDraft.changePath(
          "/from-buffer|v2/{id}",
          "/now-current/{id}",
        );
        await englishDraft.panel.waitFor({ state: "detached" });
        await englishDraft.opener.click();
        const updated = englishDraft.panel.getByRole("combobox", {
          name: labels.en.operation,
        });
        await updated.selectOption({
          label: "GET /catalog/now-current/{id} (line 9)",
        });
        assert.equal(
          await updated.getByRole("option", { name: labels.en.option }).count(),
          0,
        );
        assert.equal(
          await englishDraft.panel
            .getByRole("textbox", { name: labels.en.base })
            .inputValue(),
          "",
        );
        assert.deepEqual(received, [
          ["GET", "/local/catalog/from-buffer%7Cv2/a/b?q=red%20blue"],
        ]);
        assert.equal(
          await service.api.read(session.id, requestFile),
          originalRequest,
        );
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
    } finally {
      server.closeAllConnections();
      if (server.listening) await server[Symbol.asyncDispose]();
      await service.shutdown();
      service.store.db.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
