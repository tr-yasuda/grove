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
import { browserSignal } from "./browserSignal.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const operationTimeoutMs = 14_000;

const javaFile = "Products.java";
const requestFile = "requests.http";
const source = `import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.GetMapping;

@RestController
@RequestMapping("/store")
class Products {
  @GetMapping("/from-disk")
  String find() { return "product"; }
}
`;

test(
  "未保存の Spring MVC 宣言から下書きを作り、.http で明示的に一度送信する",
  {
    timeout: 90_000,
    skip: jdkCompilerAvailable()
      ? false
      : "JDK 17 以降の jdk.compiler が必要です。",
  },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-spring-mvc-browser-"));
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
      const originalRequests = `GET ${origin}/existing`;
      await mkdir(repository);
      await writeFile(join(repository, javaFile), source);
      await writeFile(join(repository, requestFile), originalRequests);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      const session = await service.create(repository, "Spring MVC");
      const browser = await launchChromium();
      try {
        const errors: string[] = [];
        const refreshStarted = browserSignal(
          "Spring MVC の再解析の応答",
          operationTimeoutMs,
        );
        const finishRefresh = deferred<void>();
        const cancellations: string[] = [];
        let heldRequest: string | undefined;
        let delayRefresh = false;
        const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
          ...service.api,
          springMvcEndpoints: async (...args) => {
            const delayResponse = delayRefresh;
            const pending = service.api.springMvcEndpoints(...args);
            const result = await (delayResponse
              ? pending.catch(refreshStarted.fail)
              : pending);
            if (delayResponse) {
              if (
                result.kind !== "endpoints" ||
                !result.endpoints.some(
                  (item) =>
                    item.method === "GET" &&
                    item.path === "/store/before-stale",
                )
              )
                refreshStarted.fail(
                  Error("保留対象の GET /store/before-stale がありません。"),
                );
              heldRequest = args[0];
              refreshStarted.resolve();
              await finishRefresh.promise;
            }
            return result;
          },
          cancelSpringMvcEndpoints: (request) => {
            cancellations.push(request);
            service.api.cancelSpringMvcEndpoints(request);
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
                  const invoke = Reflect.get(window, "invoke");
                  const response: unknown = await invoke(operation, ...args);
                  if (
                    operation === "springMvcEndpoints" &&
                    typeof args[1] === "string" &&
                    args[1].includes("/before-stale")
                  )
                    Reflect.set(window, "springMvcStaleResponseArrived", true);
                  return response;
                },
                on: () => () => {},
              });
            },
            { id: session.id, path: javaFile, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          return page.locator('.gc-file-host[aria-busy="false"]');
        }
        async function changeMapping(
          page: Page,
          currentPath: string,
          mapping: string,
        ) {
          await page
            .locator('.gc-file-host[aria-busy="false"] .view-line')
            .getByText(currentPath)
            .click();
          await replaceMappingLine(page, mapping);
        }

        async function replaceMappingLine(page: Page, mapping: string) {
          await page.keyboard.press("Home");
          await page.keyboard.press("Home");
          await page.keyboard.press("Shift+End");
          await page.keyboard.insertText(mapping);
        }

        const screenshots = process.env.GROVE_SPRING_MVC_SCREENSHOTS;
        const page = await browser.newPage({
          viewport: { width: 1320, height: 780 },
        });
        const editor = await openEditor(page, "ja");
        await changeMapping(
          page,
          "/from-disk",
          '  @GetMapping("/from-buffer")',
        );
        const opener = page.getByRole("button", {
          name: "Spring MVC のエンドポイント",
        });
        await opener.click();
        const panel = page.getByRole("region", {
          name: "Spring MVC のエンドポイント",
        });
        const endpoint = panel.getByRole("combobox", {
          name: "エンドポイント",
        });
        await endpoint.selectOption({
          label: "GET /store/from-buffer（9 行）",
        });
        const expectedRequest = `GET ${origin}/store/from-buffer`;
        await panel
          .getByRole("textbox", { name: "ローカルサーバー URL" })
          .fill(origin);
        assert.equal(
          await panel
            .getByRole("textbox", { name: ".http 下書き" })
            .inputValue(),
          expectedRequest,
        );
        assert.equal(await service.api.read(session.id, javaFile), source);
        assert.deepEqual(received, []);
        if (screenshots)
          await page.screenshot({ path: `${screenshots}-ja.png` });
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
        const controller = new AbortController();
        try {
          const [message] = await Promise.all([
            page
              .waitForEvent("dialog", { signal: controller.signal })
              .then(async (dialog) => {
                await dialog.accept();
                return dialog.message();
              }),
            page.getByTitle(requestFile, { exact: true }).click(),
          ]);
          assert.match(message, /未保存の変更/);
        } finally {
          controller.abort();
        }
        await editor.locator(".view-line").getByText(originalRequests).click();
        await page.keyboard.press(`${modifier}+End`);
        await page.keyboard.press("Enter");
        await page.keyboard.insertText("###");
        await page.keyboard.press("Enter");
        await page.keyboard.press(`${modifier}+v`);
        await editor.locator(".view-line").getByText(expectedRequest).waitFor();
        await page.getByRole("button", { name: "HTTP リクエスト" }).click();
        const preview = page.getByRole("region", { name: "HTTP リクエスト" });
        await preview.getByText(expectedRequest, { exact: true }).waitFor();
        assert.deepEqual(received, []);
        assert.equal(
          await service.api.read(session.id, requestFile),
          originalRequests,
        );
        await preview.getByRole("button", { name: "1件を送信" }).click();
        await preview.getByText("HTTP 200", { exact: true }).waitFor();
        assert.deepEqual(received, [["GET", "/store/from-buffer"]]);
        await page.close();

        const english = await browser.newPage({
          viewport: { width: 960, height: 680 },
        });
        const englishEditor = await openEditor(english, "en");
        await changeMapping(
          english,
          "/from-disk",
          '  @GetMapping({"/summary", "/products/{id}"})',
        );
        const englishOpener = english.getByRole("button", {
          name: "Spring MVC endpoints",
        });
        await englishOpener.press("Enter");
        const englishPanel = english.getByRole("region", {
          name: "Spring MVC endpoints",
        });
        const endpointChoices = englishPanel.getByRole("combobox", {
          name: "Endpoint",
        });
        await endpointChoices
          .getByRole("option", { name: "GET /store/summary (line 9)" })
          .waitFor({ state: "attached" });
        await endpointChoices.selectOption({
          label: "GET /store/products/{id} (line 9)",
        });
        const serverUrl = englishPanel.getByRole("textbox", {
          name: "Local server URL",
        });
        const pathId = englishPanel.getByRole("textbox", { name: "Path id" });
        const draft = englishPanel.getByRole("textbox", {
          name: ".http draft",
        });
        await serverUrl.fill(`${origin}/context`);
        assert.equal(await draft.count(), 0);
        await pathId.fill("blue/red");
        assert.equal(
          await draft.inputValue(),
          `GET ${origin}/context/store/products/blue%2Fred`,
        );
        await serverUrl.fill("http://example.invalid");
        assert.equal(await draft.count(), 0);
        await serverUrl.fill(`${origin}/context`);
        await englishPanel
          .getByRole("button", { name: "Go to declaration" })
          .press("Enter");
        assert(
          await englishEditor.evaluate((editor) =>
            editor.contains(document.activeElement),
          ),
        );

        await english.waitForFunction(() => {
          const host = document.querySelector(".gc-file-host");
          const line = host?.querySelector(".line-numbers.active-line-number");
          if (!host || line?.textContent !== "9") return false;
          const declaration = Array.from(
            host.querySelectorAll(".view-line"),
          ).find((row) => row.textContent?.includes("find()"));
          if (!declaration) return false;
          const bounds = declaration.getBoundingClientRect();
          const viewport = host.getBoundingClientRect();
          return (
            bounds.top >= viewport.top &&
            bounds.bottom <= viewport.bottom &&
            declaration.contains(
              document.elementFromPoint(
                bounds.left + 1,
                bounds.top + bounds.height / 2,
              ),
            )
          );
        });
        if (screenshots)
          await english.screenshot({ path: `${screenshots}-en.png` });

        await english.keyboard.press("ArrowUp");
        await replaceMappingLine(english, '  @GetMapping("/before-stale")');
        await englishPanel.waitFor({ state: "detached" });
        try {
          delayRefresh = true;
          await englishOpener.press("Enter");
          await refreshStarted.wait();
          await changeMapping(
            english,
            "/before-stale",
            '  @GetMapping("/current")',
          );
          await englishPanel.waitFor({ state: "detached" });
          delayRefresh = false;
          await englishOpener.press("Enter");
          await endpointChoices.selectOption({
            label: "GET /store/current (line 9)",
          });
        } finally {
          finishRefresh.resolve();
        }
        await english.waitForFunction(
          () => Reflect.get(window, "springMvcStaleResponseArrived") === true,
        );
        assert.equal(
          await endpointChoices
            .getByRole("option", { name: /before-stale/ })
            .count(),
          0,
        );
        assert.equal(await serverUrl.inputValue(), "");
        assert.deepEqual(cancellations, [heldRequest]);
        assert.equal(await service.api.read(session.id, javaFile), source);
        assert.deepEqual(received, [["GET", "/store/from-buffer"]]);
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
