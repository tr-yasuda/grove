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
const source = `import io.micronaut.http.MediaType;
import io.micronaut.http.annotation.Controller;
import io.micronaut.http.annotation.Get;

@Controller("/products")
class Products {
  @Get(produces = MediaType.TEXT_PLAIN)
  String index() { return "products"; }

  @Get("/from-disk/{id}")
  String find(String id) { return id; }

  @Get("/from-buffer/latest")
  String latest() { return "latest"; }
}
`;

function editorLines(page: Page) {
  return page.locator('.gc-file-host[aria-busy="false"] .view-line');
}

async function replaceMapping(page: Page, previous: string, next: string) {
  await editorLines(page).getByText(previous).click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.insertText(`  @Get("${next}")`);
}

test(
  "未保存の Micronaut 宣言に移動し、下書きを .http で明示的に1件送信する",
  {
    timeout: 90_000,
    skip: jdkCompilerAvailable()
      ? false
      : "JDK 17 以降の jdk.compiler が必要です。",
  },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-micronaut-browser-"));
    const repository = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    const received: { method?: string; url?: string }[] = [];
    const server = createServer((request, response) => {
      received.push({ method: request.method, url: request.url });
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
      const session = await service.create(repository, "Micronaut");
      const browser = await launchChromium();
      const held = browserSignal(
        "保留した Micronaut 解析の応答",
        operationTimeoutMs,
      );
      const release = deferred<void>();
      const cancellations: string[] = [];
      let staleRequestId: string | undefined;
      try {
        const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
          ...service.api,
          async micronautHttpEndpoints(requestId, text, fileName) {
            const pending = service.api.micronautHttpEndpoints(
              requestId,
              text,
              fileName,
            );
            if (!text.includes("/before-stale/{id}")) return pending;
            const result = await pending.catch(held.fail);
            if (
              result.kind !== "endpoints" ||
              !result.endpoints.some(
                ({ path }) => path === "/products/before-stale/{id}",
              )
            )
              held.fail(Error("保留対象の Micronaut 候補がありません。"));
            staleRequestId = requestId;
            held.resolve();
            await release.promise;
            return result;
          },
          cancelMicronautHttpEndpoints(requestId) {
            cancellations.push(requestId);
            service.api.cancelMicronautHttpEndpoints(requestId);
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
        const errors: string[] = [];
        async function openEditor(locale: "ja" | "en", width: number) {
          const page = await browser.newPage({
            viewport: { width, height: 760 },
          });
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
                    operation === "micronautHttpEndpoints" &&
                    typeof args[1] === "string" &&
                    args[1].includes("/before-stale/{id}")
                  )
                    Reflect.set(window, "staleMicronautReplyArrived", true);
                  return result;
                },
                on: () => () => {},
              });
            },
            { id: session.id, path: javaFile, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          return page;
        }
        const japanese = await openEditor("ja", 800);
        await replaceMapping(japanese, "/from-disk/{id}", "/from-buffer/{id}");

        const title = "Micronaut の HTTP 下書き";
        const opener = japanese.getByRole("button", { name: title });
        const actions = japanese.getByRole("button", {
          name: "このファイルの操作",
          exact: true,
        });
        await actions.click();
        await japanese
          .getByRole("searchbox", { name: "ファイルの操作を検索" })
          .fill("Micronaut HTTP drafts");
        await opener.waitFor();
        await japanese
          .getByRole("button", { name: /Spring MVC|OpenFeign|Jakarta REST/ })
          .waitFor({ state: "hidden" });
        const screenshots = process.env.GROVE_MICRONAUT_SCREENSHOTS;
        if (screenshots)
          await japanese.screenshot({ path: `${screenshots}-actions-ja.png` });
        await actions.click();
        await opener.press("Enter");
        const panel = japanese.getByRole("region", { name: title });
        const endpoint = panel.getByRole("combobox", {
          name: "エンドポイント",
        });
        const variableLabel = "GET /products/from-buffer/{id}（11 行）";
        await endpoint.selectOption({ label: variableLabel });
        await endpoint
          .getByRole("option", { name: "GET /products（8 行）" })
          .waitFor({ state: "attached" });
        await panel.getByRole("button", { name: "宣言へ移動" }).click();
        await japanese.waitForFunction(() => {
          const editor = document.querySelector(".gc-file-host .monaco-editor");
          return (
            editor?.contains(document.activeElement) &&
            editor.querySelector(".line-numbers.active-line-number")
              ?.textContent === "11"
          );
        });
        const path =
          "/shop/products/from-buffer/%E6%97%A5%E6%9C%AC%20%E8%AA%9E%2B";
        const draft = `GET ${origin}${path}`;
        await panel
          .getByRole("textbox", { name: "ローカルサーバー URL" })
          .fill(`${origin}/shop/`);
        const pathInput = panel.getByRole("textbox", { name: "パス id" });
        await pathInput.fill("latest");
        const overlappingPath = panel.getByRole("alert").filter({
          hasText: "このパスは同じ HTTP メソッドの別の宣言にも一致します。",
        });
        await overlappingPath.waitFor();
        assert.equal(
          await panel.getByRole("textbox", { name: ".http 下書き" }).count(),
          0,
        );
        assert.equal(
          await panel.getByRole("button", { name: "下書きをコピー" }).count(),
          0,
        );
        if (screenshots) {
          await overlappingPath.scrollIntoViewIfNeeded();
          await japanese.screenshot({ path: `${screenshots}-overlap-ja.png` });
        }
        await endpoint.selectOption({
          label: "GET /products/from-buffer/latest（14 行）",
        });
        assert.equal(
          await panel
            .getByRole("textbox", { name: ".http 下書き" })
            .inputValue(),
          `GET ${origin}/shop/products/from-buffer/latest`,
        );
        await endpoint.selectOption({ label: variableLabel });
        await pathInput.fill("日本 語+");
        const draftField = panel.getByRole("textbox", { name: ".http 下書き" });
        assert.equal(await draftField.inputValue(), draft);
        assert(
          await draftField.evaluate(
            (preview) => preview.scrollHeight <= preview.clientHeight + 1,
          ),
          "狭い画面で下書きの URL が入力欄の下に隠れています。",
        );
        assert.equal(await service.api.read(session.id, javaFile), source);
        assert.deepEqual(received, []);

        if (screenshots)
          await japanese.screenshot({ path: `${screenshots}-ja.png` });
        const copy = panel.getByRole("button", { name: "下書きをコピー" });
        await copy.press("Enter");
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
        const dialogWait = new AbortController();
        try {
          const [message] = await Promise.all([
            japanese
              .waitForEvent("dialog", { signal: dialogWait.signal })
              .then(async (dialog) => {
                const message = dialog.message();
                await dialog.accept();
                return message;
              }),
            japanese.getByTitle(requestFile, { exact: true }).click(),
          ]);
          assert.match(message, /未保存の変更/);
        } finally {
          dialogWait.abort();
        }
        await editorLines(japanese).getByText(existing).click();
        await japanese.keyboard.press(`${modifier}+End`);
        await japanese.keyboard.insertText("\n###\n");
        await japanese.keyboard.press(`${modifier}+v`);
        await editorLines(japanese).getByText(draft).waitFor();
        await japanese.getByRole("button", { name: "HTTP リクエスト" }).click();
        const preview = japanese.getByRole("region", {
          name: "HTTP リクエスト",
        });
        await preview.getByText(draft, { exact: true }).waitFor();
        assert.equal(await service.api.read(session.id, requestFile), existing);
        assert.deepEqual(received, []);
        await preview.getByRole("button", { name: "1件を送信" }).click();
        await preview.getByText("HTTP 200", { exact: true }).waitFor();
        await preview
          .getByText("product route reached", { exact: true })
          .waitFor();
        assert.deepEqual(received, [{ method: "GET", url: path }]);
        await japanese.close();

        const english = await openEditor("en", 720);
        const englishTitle = "Micronaut HTTP drafts";
        const englishOpener = english.getByRole("button", {
          name: englishTitle,
        });
        const englishPanel = english.getByRole("region", {
          name: englishTitle,
        });
        const englishEndpoint = englishPanel.getByRole("combobox", {
          name: "Endpoint",
        });
        await englishOpener.press("Enter");
        await englishEndpoint.selectOption({
          label: "GET /products/from-disk/{id} (line 11)",
        });
        const base = englishPanel.getByRole("textbox", {
          name: "Local server URL",
        });
        await base.fill(`${origin}/shop`);
        await englishPanel
          .getByRole("textbox", { name: "Path id" })
          .fill("sku 42");
        assert.equal(
          await englishPanel
            .getByRole("textbox", { name: ".http draft" })
            .inputValue(),
          `GET ${origin}/shop/products/from-disk/sku%2042`,
        );
        if (screenshots) {
          await english.screenshot({ path: `${screenshots}-en.png` });
          await englishPanel
            .getByRole("button", { name: "Copy draft" })
            .scrollIntoViewIfNeeded();
          await english.screenshot({ path: `${screenshots}-draft-en.png` });
        }
        await englishPanel.getByRole("button", { name: "Close" }).click();

        await replaceMapping(english, "/from-disk/{id}", "/before-stale/{id}");
        await englishOpener.press("Enter");
        await held.wait();
        await replaceMapping(english, "/before-stale/{id}", "/current/{id}");
        await englishPanel.waitFor({ state: "detached" });
        await englishOpener.press("Enter");
        await englishEndpoint.selectOption({
          label: "GET /products/current/{id} (line 11)",
        });
        release.resolve();
        await english.waitForFunction(
          () => Reflect.get(window, "staleMicronautReplyArrived") === true,
        );
        assert.equal(
          await englishEndpoint
            .getByRole("option", { name: /before-stale/ })
            .count(),
          0,
        );
        assert.equal(await base.inputValue(), "");
        assert(staleRequestId);
        assert.deepEqual(cancellations, [staleRequestId]);
        assert.deepEqual(received, [{ method: "GET", url: path }]);
        assert.deepEqual(errors, []);
      } finally {
        release.resolve();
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
