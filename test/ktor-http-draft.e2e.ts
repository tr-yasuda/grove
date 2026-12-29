import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { browserSignal } from "./browserSignal.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const kotlinFile = "Routes.kt";
const httpFile = "requests.http";
const source = [
  "import io.ktor.server.application.Application",
  "import io.ktor.server.routing.*",
  "val handler: RoutingHandler = {}",
  "fun Application.module() {",
  "  routing {",
  '    route("/catalog") {',
  '      get("/saved/{id}") {}',
  '      get(path = "/draft//latest", body = handler)',
  "      get {}",
  '      get("/") {}',
  "    }",
  "  }",
  "}",
].join("\n");

test(
  "日英の画面で未保存の Ktor 宣言へ移動し、下書きを確認して HTTP リクエストを送る",
  {
    skip:
      process.env.GROVE_TEST_KOTLINC !== "1"
        ? "GROVE_TEST_KOTLINC=1 と Kotlin/JVM の配布物が必要です。"
        : false,
    timeout: 100_000,
  },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-ktor-browser-"));
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "profile.sqlite"), () => {});
    const received: { method?: string; url?: string }[] = [];
    const server = createServer((request, response) => {
      received.push({ method: request.method, url: request.url });
      response.end("request received");
    });
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      assert(address && typeof address !== "string");
      const origin = `http://127.0.0.1:${address.port}`;
      const existing = `GET ${origin}/existing`;
      const repository = join(scratch, "repository");
      await mkdir(repository);
      await writeFile(join(repository, kotlinFile), source);
      await writeFile(join(repository, httpFile), existing);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      const browser = await launchChromium();
      try {
        const screenshots = process.env.GROVE_KTOR_SCREENSHOTS;
        const errors: string[] = [];
        const paths = {
          ja: [
            "/mount/catalog/draft/%E6%97%A5%E6%9C%AC%20%E8%AA%9E%2B",
            "日本 語+",
          ],
          en: ["/mount/catalog/draft/42", "42"],
        } as const;
        for (const locale of ["ja", "en"] as const) {
          const label = (ja: string, en: string) => (locale === "ja" ? ja : en);
          const [requestedPath, idValue] = paths[locale];
          const session = await service.api.create(
            repository,
            `Ktor ${locale}`,
          );
          const page = await browser.newPage({
            viewport: { width: locale === "ja" ? 940 : 750, height: 760 },
          });
          page.setDefaultTimeout(12_000);
          page.on("pageerror", (error) => errors.push(error.message));
          const staleStarted = browserSignal(
            "保留した Kotlin 解析の応答",
            12_000,
          );
          const staleCancelled = browserSignal(
            "保留した Kotlin 解析への中止要求",
            12_000,
          );
          const deliverStale = deferred<void>();
          let staleRequest: string | undefined;
          const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
            ...service.api,
            async inspectKtorRoutes(id, request, text) {
              const result = await service.api.inspectKtorRoutes(
                id,
                request,
                text,
              );
              if (text.includes("/stale/{id}")) {
                assert(
                  result.kind === "routes" &&
                    result.routes.some(
                      ({ path }) => path === "/catalog/stale/{id}",
                    ),
                );
                staleRequest = request;
                staleStarted.resolve();
                await deliverStale.promise;
              }
              return result;
            },
            cancelKtorRoutes(request) {
              if (request === staleRequest) staleCancelled.resolve();
              service.api.cancelKtorRoutes(request);
            },
            choose: async () => undefined,
            flushDraftStorage: () => {},
            reloadRenderer: async () => {},
            setDialogLanguage: () => {},
            pluginCatalog: async () => "",
            terminal: async () => {},
            input: () => {},
            terminalDrained: () => {},
          };
          try {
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
                window.grove = {
                  invoke: async (operation, ...args) => {
                    const reply = await window.invoke(operation, ...args);
                    if (
                      operation === "inspectKtorRoutes" &&
                      typeof args[2] === "string" &&
                      args[2].includes("/stale/{id}")
                    ) {
                      requestAnimationFrame(() =>
                        requestAnimationFrame(() =>
                          Reflect.set(window, "staleKtorReplyArrived", true),
                        ),
                      );
                    }
                    return reply;
                  },
                  on: () => () => {},
                };
              },
              { id: session.id, path: kotlinFile, locale },
            );
            await page.goto(
              new URL("../dist/index.html", import.meta.url).href,
            );
            const lines = page.locator(".gc-file-host .view-line");
            async function replaceRoute(oldPath: string, newPath: string) {
              await lines.filter({ hasText: `get("${oldPath}") {}` }).click();
              await page.keyboard.press("End");
              await page.keyboard.press("Shift+Home");
              await page.keyboard.insertText(`get("${newPath}") {}`);
              await lines.filter({ hasText: `get("${newPath}") {}` }).waitFor();
            }

            const title = label("Ktor の HTTP 下書き", "Ktor HTTP drafts");
            await page
              .getByRole("button", {
                name: label("このファイルの操作", "Actions for this file"),
                exact: true,
              })
              .click();
            await page
              .getByRole("searchbox", {
                name: label("ファイルの操作を検索", "Search file actions"),
              })
              .fill(label("Ktor HTTP drafts", "Ktor の HTTP 下書き"));
            const opener = page.getByRole("button", {
              name: title,
              exact: true,
            });
            const panel = page.getByRole("region", { name: title });
            const candidate = panel.getByRole("combobox", {
              name: label("ルート候補", "Route candidate"),
            });
            const draftField = panel.getByRole("textbox", {
              name: label(".http 下書き", ".http draft"),
            });
            if (screenshots)
              await page.screenshot({
                path: join(screenshots, `ktor-actions-${locale}.png`),
              });

            if (locale === "en") {
              await replaceRoute("/saved/{id}", "/stale/{id}");
              await opener.press("Enter");
              await staleStarted.wait();
              await replaceRoute("/stale/{id}", "/draft/{id}");
              await staleCancelled.wait();
              deliverStale.resolve();
              await page.waitForFunction(
                () => Reflect.get(window, "staleKtorReplyArrived") === true,
              );
              assert.equal(await panel.count(), 0);
            } else {
              await replaceRoute("/saved/{id}", "/draft/{id}");
            }

            await opener.press("Enter");
            const routeLabels = (path: string, line: number) =>
              label(`GET ${path}（${line} 行）`, `GET ${path} (line ${line})`);
            const variableLabel = routeLabels("/catalog/draft/{id}", 7);
            await candidate.selectOption({ label: variableLabel });
            assert.deepEqual(
              await candidate.getByRole("option").allTextContents(),
              [
                label("ルートを選択", "Select a route"),
                variableLabel,
                routeLabels("/catalog/draft/latest", 8),
                routeLabels("/catalog", 9),
                routeLabels("/catalog/", 10),
              ],
            );
            if (locale === "ja") {
              await panel.getByRole("button", { name: "宣言へ移動" }).click();
              const marker = "/*location*/";
              await page.keyboard.insertText(marker);
              await lines
                .filter({ hasText: `${marker}get("/draft/{id}") {}` })
                .waitFor();
              for (const _ of marker) await page.keyboard.press("Backspace");
              await panel.waitFor({ state: "detached" });
              await opener.press("Enter");
              await candidate.selectOption({ label: variableLabel });
            }

            await panel
              .getByRole("textbox", {
                name: label("ローカルサーバー URL", "Local server URL"),
              })
              .fill(`${origin}/mount/`);
            const input = panel.getByRole("textbox", {
              name: label("パス id", "Path id"),
            });
            await input.fill("latest");
            const conflict = panel.getByRole("alert").filter({
              hasText: label(
                "このパスは同じ HTTP メソッドの別の宣言にも一致します。",
                "This path also matches another declaration for the same HTTP method.",
              ),
            });
            await conflict.waitFor();
            assert.equal(await draftField.count(), 0);
            const copy = panel.getByRole("button", {
              name: label("下書きをコピー", "Copy draft"),
            });
            assert.equal(await copy.count(), 0);
            if (screenshots && locale === "ja") {
              await conflict.scrollIntoViewIfNeeded();
              await page.screenshot({
                path: join(screenshots, "ktor-overlap-ja.png"),
              });
            }
            await candidate.selectOption({
              label: routeLabels("/catalog/draft/latest", 8),
            });
            assert.equal(
              await draftField.inputValue(),
              `GET ${origin}/mount/catalog/draft/latest`,
            );
            await candidate.selectOption({ label: routeLabels("/catalog", 9) });
            assert.equal(
              await draftField.inputValue(),
              `GET ${origin}/mount/catalog`,
            );
            await candidate.selectOption({
              label: routeLabels("/catalog/", 10),
            });
            assert.equal(
              await draftField.inputValue(),
              `GET ${origin}/mount/catalog/`,
            );
            await candidate.selectOption({ label: variableLabel });
            await input.fill(idValue);
            const draft = `GET ${origin}${requestedPath}`;
            assert.equal(await draftField.inputValue(), draft);
            assert(
              await draftField.evaluate(
                (field) => field.scrollHeight <= field.clientHeight + 1,
              ),
            );
            assert.equal(received.length, locale === "ja" ? 0 : 1);
            assert.equal(
              await service.api.read(session.id, kotlinFile),
              source,
            );
            await copy.scrollIntoViewIfNeeded();
            const heading = await panel
              .getByRole("heading", { name: title })
              .boundingBox();
            const panelBounds = await panel.boundingBox();
            assert(
              heading && panelBounds && heading.y >= panelBounds.y,
              "下書きまで移動しても見出しを表示する",
            );
            const partlyClipped = (element: Element) => {
              const area = element
                .closest(".overflow-auto")
                ?.getBoundingClientRect();
              const field = element.getBoundingClientRect();
              return (
                !area ||
                field.top < area.top - 1 ||
                field.bottom > area.bottom + 1
              );
            };
            assert.equal(
              await candidate.evaluate(partlyClipped),
              false,
              "ルート候補とコピーを同時に表示する",
            );
            assert.equal(
              await copy.evaluate(partlyClipped),
              false,
              "ルート候補とコピーを同時に表示する",
            );
            if (screenshots) {
              await page.screenshot({
                path: join(screenshots, `ktor-draft-${locale}.png`),
              });
            }
            if (locale === "en") {
              await page.setViewportSize({ width: 720, height: 620 });
              await panel.getByRole("button", { name: "Close" }).focus();
              await page.keyboard.press("Tab");
              assert(
                await candidate.evaluate(
                  (field) => field === document.activeElement,
                ),
              );
              assert.equal(
                await candidate.evaluate(partlyClipped),
                false,
                "高さが小さくてもフォーカスした候補を表示する",
              );
              if (screenshots)
                await page.screenshot({
                  path: join(screenshots, "ktor-compact-candidate-en.png"),
                });
              await input.focus();
              await page.keyboard.press("Tab");
              await page.keyboard.press("Tab");
              assert(
                await copy.evaluate(
                  (button) => button === document.activeElement,
                ),
              );
              assert.equal(
                await copy.evaluate(partlyClipped),
                false,
                "高さが小さくてもフォーカスしたコピーを表示する",
              );
              if (screenshots)
                await page.screenshot({
                  path: join(screenshots, "ktor-compact-copy-en.png"),
                });
              await page.setViewportSize({ width: 750, height: 760 });
            }
            await copy.press("Enter");
            const copyStatus = panel.getByRole("status");
            await copyStatus.waitFor();
            const modifier = process.platform === "darwin" ? "Meta" : "Control";
            if (
              (await copyStatus.innerText()).includes(
                label("選択しました", "Draft selected"),
              )
            )
              await page.keyboard.press(`${modifier}+c`);
            await page.keyboard.press("Escape");
            await panel.waitFor({ state: "detached" });
            assert(
              await opener.evaluate(
                (button) => button === document.activeElement,
              ),
            );
            await page
              .getByRole("button", {
                name: label("ファイル", "Files"),
                exact: true,
              })
              .click();
            page.once("dialog", (dialog) => void dialog.accept());
            await page.getByTitle(httpFile, { exact: true }).click();
            await lines.getByText(existing).click();
            await page.keyboard.press(`${modifier}+End`);
            await page.keyboard.insertText("\n###\n");
            await page.keyboard.press(`${modifier}+v`);
            await lines.getByText(draft).waitFor();
            const httpTitle = label("HTTP リクエスト", "HTTP request");
            await page
              .getByRole("button", { name: httpTitle, exact: true })
              .click();
            const preview = page.getByRole("region", { name: httpTitle });
            await preview.getByText(draft, { exact: true }).waitFor();
            assert.equal(received.length, locale === "ja" ? 0 : 1);
            await preview
              .getByRole("button", {
                name: label("1件を送信", "Send one request"),
              })
              .click();
            await preview.getByText("HTTP 200", { exact: true }).waitFor();
            await preview
              .getByText("request received", { exact: true })
              .waitFor();
            if (screenshots)
              await page.screenshot({
                path: join(screenshots, `ktor-response-${locale}.png`),
              });
            assert.equal(
              await service.api.read(session.id, httpFile),
              existing,
            );
          } finally {
            deliverStale.resolve();
            await page.close();
          }
        }
        assert.deepEqual(received, [
          { method: "GET", url: paths.ja[0] },
          { method: "GET", url: paths.en[0] },
        ]);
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
