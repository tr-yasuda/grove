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
import { browserSignal } from "./browserSignal.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const operationTimeoutMs = 14_000;
const javaFile = "Products.java";
const requestFile = "requests.http";
const source = `import jakarta.ws.rs.GET;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.Produces;

@Path("/products/")
public class Products {
  @GET
  @Path("/from-disk/{id}/")
  @Produces("text/plain")
  public String plain() { return "product"; }

  @GET
  @Path("/from-buffer/{item}/")
  @Produces("application/json")
  public String json() { return "{}"; }
}
`;

const japaneseTitle = "Jakarta REST の HTTP 下書き";
const englishTitle = "Jakarta REST HTTP drafts";

function editorLines(page: Page) {
  return page.locator('.gc-file-host[aria-busy="false"] .view-line');
}

async function changePath(page: Page, oldText: string, newSuffix: string) {
  await editorLines(page).getByText(oldText).click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.insertText(`  @Path("${newSuffix}")`);
}

test(
  "未保存の Jakarta REST 宣言から下書きを作り、.http で明示的に一度送信する",
  {
    timeout: 90_000,
    skip: jdkCompilerAvailable()
      ? false
      : "JDK 17 以降の jdk.compiler が必要です。",
  },
  async () => {
    const scratch = await mkdtemp(
      join(tmpdir(), "grove-jakarta-rest-browser-"),
    );
    const repository = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    const received: { method?: string; url?: string; accept?: string }[] = [];
    const server = createServer((request, response) => {
      received.push({
        method: request.method,
        url: request.url,
        accept: request.headers.accept,
      });
      response.end("product route reached");
    });
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      assert(address && typeof address !== "string");
      const origin = `http://127.0.0.1:${address.port}`;
      const existing = `GET ${origin}/existing`;
      await mkdir(repository);
      await writeFile(join(repository, javaFile), source);
      await writeFile(join(repository, requestFile), existing);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      const session = await service.create(repository, "Jakarta REST");
      const browser = await launchChromium();
      const screenshots = process.env.GROVE_JAKARTA_REST_SCREENSHOTS;
      const heldResponse = browserSignal(
        "保留した Jakarta REST 解析の応答",
        operationTimeoutMs,
      );
      const releaseResponse = deferred<void>();
      const cancellations: string[] = [];
      let heldRequest: string | undefined;
      try {
        const errors: string[] = [];
        const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
          ...service.api,
          async jakartaRestEndpoints(...args) {
            const pending = service.api.jakartaRestEndpoints(...args);
            if (!args[1].includes("/before-stale")) return pending;
            const outcome = await pending.catch(heldResponse.fail);
            if (
              outcome.kind !== "endpoints" ||
              !outcome.endpoints.some(
                ({ path }) => path === "/products/before-stale",
              )
            )
              heldResponse.fail(
                Error("保留対象の Jakarta REST 候補がありません。"),
              );
            heldRequest = args[0];
            heldResponse.resolve();
            await releaseResponse.promise;
            return outcome;
          },
          cancelJakartaRestEndpoints(request) {
            cancellations.push(request);
            service.api.cancelJakartaRestEndpoints(request);
          },
          choose: async () => undefined,
          terminal: async () => {},
          input: () => {},
          terminalDrained: () => {},
          flushDraftStorage: () => {},
          reloadRenderer: async () => {},
          setDialogLanguage: () => {},
          pluginCatalog: async () => "",
        };
        async function openEditor(page: Page, locale: "ja" | "en") {
          page.setDefaultTimeout(operationTimeoutMs);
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
                invoke: async (operation: string, ...args: unknown[]) => {
                  const result: unknown = await Reflect.get(window, "invoke")(
                    operation,
                    ...args,
                  );
                  if (
                    operation === "jakartaRestEndpoints" &&
                    typeof args[1] === "string" &&
                    args[1].includes("/before-stale")
                  )
                    Reflect.set(window, "staleJakartaRestReplyArrived", true);
                  return result;
                },
                on: () => () => {},
              });
            },
            { id: session.id, path: javaFile, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
        }

        const japanese = await browser.newPage({
          viewport: { width: 800, height: 760 },
        });
        await openEditor(japanese, "ja");
        await changePath(japanese, "/from-disk", "/from-buffer/{id}/");
        const opener = japanese.getByRole("button", { name: japaneseTitle });
        const actions = japanese.getByRole("button", {
          name: "このファイルの操作",
          exact: true,
        });
        await actions.click();
        await japanese
          .getByRole("searchbox", { name: "ファイルの操作を検索" })
          .fill(englishTitle);
        await opener.waitFor();
        await japanese
          .getByRole("button", { name: /Spring MVC|OpenFeign/ })
          .waitFor({ state: "hidden" });
        if (screenshots)
          await japanese.screenshot({ path: screenshots + "-actions.png" });
        await actions.click();
        await opener.click();
        const panel = japanese.getByRole("region", { name: japaneseTitle });
        const endpoint = panel.getByRole("combobox", {
          name: "エンドポイント",
        });
        await endpoint.selectOption({
          label: "Products.plain · GET /products/from-buffer/{id}/（10 行）",
        });
        await endpoint
          .getByRole("option", {
            name: "Products.json · GET /products/from-buffer/{item}/（15 行）",
          })
          .waitFor({ state: "attached" });
        await panel.getByText(/同じ HTTP メソッドとパス/).waitFor();
        const path =
          "/shop/api/products/from-buffer/%E6%97%A5%E6%9C%AC%20%E8%AA%9E%2B/";
        const draft = `GET ${origin}${path}`;
        await panel
          .getByRole("textbox", { name: "ローカルサーバー URL" })
          .fill(`${origin}/shop/api/`);
        await panel.getByRole("textbox", { name: "パス id" }).fill("日本 語+");
        assert.equal(
          await panel
            .getByRole("textbox", { name: ".http 下書き" })
            .inputValue(),
          draft,
        );
        assert(
          await panel
            .getByRole("textbox", { name: ".http 下書き" })
            .evaluate(
              (preview) => preview.scrollHeight <= preview.clientHeight + 1,
            ),
          "狭い画面で展開後の URL が下書き欄の中に隠れています。",
        );
        assert.equal(await service.api.read(session.id, javaFile), source);
        assert.deepEqual(received, []);
        if (screenshots)
          await japanese.screenshot({ path: `${screenshots}-ja.png` });
        const copy = panel.getByRole("button", { name: "下書きをコピー" });
        await panel.getByRole("textbox", { name: ".http 下書き" }).focus();
        await japanese.keyboard.press("Tab");
        assert(
          await copy.evaluate((button) => button === document.activeElement),
        );
        if (screenshots)
          await japanese.screenshot({ path: `${screenshots}-ja-draft.png` });
        await japanese.keyboard.press("Enter");
        const status = panel.getByRole("status").filter({ hasText: /\S/ });
        await status.waitFor();
        const modifier = process.platform === "darwin" ? "Meta" : "Control";
        if ((await status.innerText()).includes("選択"))
          await japanese.keyboard.press(`${modifier}+c`);
        await japanese.keyboard.press("Escape");
        await panel.waitFor({ state: "detached" });
        assert(
          await opener.evaluate((button) => button === document.activeElement),
        );
        await japanese
          .getByRole("button", { name: "ファイル", exact: true })
          .click();
        const controller = new AbortController();
        try {
          const [message] = await Promise.all([
            japanese
              .waitForEvent("dialog", { signal: controller.signal })
              .then(async (dialog) => {
                const message = dialog.message();
                await dialog.accept();
                return message;
              }),
            japanese.getByTitle(requestFile, { exact: true }).click(),
          ]);
          assert.match(message, /未保存の変更/);
        } finally {
          controller.abort();
        }
        await editorLines(japanese).getByText(existing).click();
        await japanese.keyboard.press(`${modifier}+End`);
        await japanese.keyboard.insertText("\n###\n");
        await japanese.keyboard.press(`${modifier}+v`);
        await editorLines(japanese).getByText(draft).waitFor();
        await japanese.keyboard.insertText("\nAccept: text/plain");
        await japanese.getByRole("button", { name: "HTTP リクエスト" }).click();
        const preview = japanese.getByRole("region", {
          name: "HTTP リクエスト",
        });
        await preview.getByText(draft, { exact: true }).waitFor();
        assert.equal(await service.api.read(session.id, requestFile), existing);
        assert.deepEqual(received, []);
        await preview.getByRole("button", { name: "1件を送信" }).click();
        await preview.getByText("HTTP 200", { exact: true }).waitFor();
        assert.deepEqual(received, [
          { method: "GET", url: path, accept: "text/plain" },
        ]);
        await japanese.close();

        const english = await browser.newPage({
          viewport: { width: 720, height: 720 },
        });
        await openEditor(english, "en");
        const englishOpener = english.getByRole("button", {
          name: englishTitle,
        });
        await englishOpener.press("Enter");
        const englishPanel = english.getByRole("region", {
          name: englishTitle,
        });
        const englishEndpoint = englishPanel.getByRole("combobox", {
          name: "Endpoint",
        });
        await englishEndpoint.selectOption({
          label: "Products.plain · GET /products/from-disk/{id}/ (line 10)",
        });
        const base = englishPanel.getByRole("textbox", {
          name: "Local server URL",
        });
        const id = englishPanel.getByRole("textbox", { name: "Path id" });
        const englishDraft = englishPanel.getByRole("textbox", {
          name: ".http draft",
        });
        await base.fill(`${origin}/shop/api`);
        await id.fill("sku/42");
        const pathError = englishPanel.getByText(
          /Path values cannot contain slashes/,
        );
        await pathError.waitFor();
        assert.equal(await englishDraft.count(), 0);
        if (screenshots) {
          await pathError.scrollIntoViewIfNeeded();
          await english.screenshot({ path: `${screenshots}-en-invalid.png` });
        }
        await id.fill("sku 42");
        assert.equal(
          await englishDraft.inputValue(),
          `GET ${origin}/shop/api/products/from-disk/sku%2042/`,
        );
        if (screenshots) {
          await englishEndpoint.scrollIntoViewIfNeeded();
          await english.screenshot({ path: `${screenshots}-en.png` });
          await englishPanel
            .getByRole("button", { name: "Copy draft" })
            .scrollIntoViewIfNeeded();
          await english.screenshot({ path: `${screenshots}-en-draft.png` });
        }
        await englishPanel
          .getByRole("button", { name: "Go to declaration" })
          .click();
        await english.waitForFunction(() => {
          const editor = document.querySelector(".gc-file-host .monaco-editor");
          return (
            editor?.contains(document.activeElement) &&
            editor.querySelector(".line-numbers.active-line-number")
              ?.textContent === "10"
          );
        });
        await englishPanel.getByRole("button", { name: "Close" }).click();

        await changePath(english, "/from-disk", "/before-stale");
        await englishOpener.press("Enter");
        await heldResponse.wait();
        try {
          await changePath(english, "/before-stale", "/current");
          await englishPanel.waitFor({ state: "detached" });
          await englishOpener.press("Enter");
          await englishEndpoint.selectOption({
            label: "Products.plain · GET /products/current (line 10)",
          });
        } finally {
          releaseResponse.resolve();
        }
        await english.waitForFunction(
          () => Reflect.get(window, "staleJakartaRestReplyArrived") === true,
        );
        assert.equal(
          await englishEndpoint
            .getByRole("option", { name: /before-stale/ })
            .count(),
          0,
        );
        assert.equal(await base.inputValue(), "");
        assert.deepEqual(cancellations, [heldRequest]);
        assert.equal(await service.api.read(session.id, javaFile), source);
        assert.deepEqual(received, [
          { method: "GET", url: path, accept: "text/plain" },
        ]);
        assert.deepEqual(errors, []);
      } finally {
        releaseResponse.resolve();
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
