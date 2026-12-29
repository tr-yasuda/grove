import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { browserSignal, waitForStep } from "./browserSignal.ts";
import { deferred } from "./deferred.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const consumerPath = "orders/src/main/java/sample/Order.java";
const servicePath = "orders/src/main/java/sample/StandardCatalog.java";
const producerPath = "orders/src/main/java/sample/ArchivedFactory.java";
const namedValue = `archive-${"historical-invoices-".repeat(5)}\n2026`;
const otherModulePath = "billing/src/main/java/sample/StandardCatalog.java";
const consumer = `package sample;
import jakarta.inject.Inject;
import jakarta.inject.Named;
interface Catalog {}
class Order {
  @Inject Catalog catalog;
  @Inject @Named(${JSON.stringify(namedValue)}) Long number;
}
`;
const implementation = `package sample;
import jakarta.enterprise.context.ApplicationScoped;
@ApplicationScoped
class StandardCatalog implements Catalog {}
`;

const producer = `package sample;
import jakarta.enterprise.inject.Produces;
import jakarta.inject.Named;
class ArchivedFactory {
  @Produces @Named(${JSON.stringify(namedValue)}) Long archive() { return 1L; }
}
`;
const operationTimeoutMs = 10_000;

test(
  "CDI の候補から Bean と producer を開き、保存版とセッションが変わったときは移動を止める",
  {
    timeout: 60_000,
    skip: jdkCompilerAvailable()
      ? false
      : "JDK 17 以降の jdk.compiler が必要です。",
  },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-cdi-browser-"));
    const repository = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    try {
      for (const [path, source] of [
        [consumerPath, consumer],
        [servicePath, implementation],
        [producerPath, producer],
        [otherModulePath, implementation],
        [
          "orders/src/test/java/sample/TestCatalog.java",
          implementation.replace("StandardCatalog", "TestCatalog"),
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
      const session = await service.create(repository, "CDI Orders");
      const second = await service.create(repository, "Other session");
      const browser = await launchChromium();
      try {
        const delayed = browserSignal("CDI の検索応答", operationTimeoutMs);
        const cancelled = browserSignal(
          "旧セッションの検索の取消",
          operationTimeoutMs,
        );
        const delivered = browserSignal(
          "取消後の CDI 応答の配信",
          operationTimeoutMs,
        );
        const release = deferred<void>();
        let delay = false;
        let delayedRequestId: string | undefined;
        let searches = 0;
        const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
          ...service.api,
          searchCdiInjection: async (...args) => {
            searches++;
            const hold = delay;
            const pending = service.api.searchCdiInjection(...args);
            if (!hold) return pending;
            const result = await pending.catch(delayed.fail);
            assert.equal(result.kind, "matches");
            delayedRequestId = args[2];
            delayed.resolve();
            await waitForStep(
              release.promise,
              "CDI の検索応答の保留解除",
              operationTimeoutMs,
            );
            delivered.resolve();
            return result;
          },
          cancelCdiInjection: (...args) => {
            service.api.cancelCdiInjection(...args);
            if (args[0] === session.id && args[1] === delayedRequestId)
              cancelled.resolve();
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
        async function open(locale: "ja" | "en", width: number) {
          const page = await browser.newPage({
            viewport: { width, height: 800 },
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
                  if (operation === "searchCdiInjection")
                    Reflect.set(window, "lastCdiResponse", args[2]);
                  return result;
                },
                on: () => () => {},
              });
            },
            { id: session.id, path: consumerPath, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          const editor = page.locator('.gc-file-host[aria-busy="false"]');
          const title =
            locale === "ja" ? "CDI の注入先" : "CDI injection targets";
          const panel = page.getByRole("region", { name: title });
          const actions = page.getByRole("button", {
            name:
              locale === "ja" ? "このファイルの操作" : "Actions for this file",
            exact: true,
          });
          const opener = page.getByRole("button", { name: title });
          async function search(text: string | RegExp) {
            await editor
              .locator(".view-line")
              .filter({ hasText: text })
              .click();
            await page.keyboard.press("Home");
            await page.keyboard.press("ArrowRight");
            if ((await actions.getAttribute("aria-expanded")) !== "true")
              await actions.click();
            await page
              .getByRole("searchbox", {
                name:
                  locale === "ja"
                    ? "ファイルの操作を検索"
                    : "Search file actions",
              })
              .fill(locale === "ja" ? "injection targets" : "注入先");
            await opener.press("Enter");
          }
          async function selectedFile() {
            return page.evaluate(() =>
              JSON.parse(localStorage.getItem("selected") ?? "null"),
            );
          }
          async function expectPosition(path: string, line: number) {
            await editor
              .locator(".line-numbers.active-line-number")
              .filter({ hasText: new RegExp(`^${line}$`) })
              .waitFor();
            await editor.locator(".monaco-editor.focused").waitFor();
            assert.equal(await selectedFile(), path);
          }
          return {
            page,
            editor,
            panel,
            opener,
            search,
            selectedFile,
            expectPosition,
          };
        }
        const screenshots = process.env.GROVE_CDI_SCREENSHOTS;
        let japanese = await open("ja", 1360);
        const bean = japanese.panel.getByRole("button", {
          name: /sample\.StandardCatalog/,
        });
        await japanese.search("@Inject Catalog catalog;");
        await bean.waitFor();
        const candidates = japanese.panel.getByRole("list", {
          name: "注入先の候補",
        });
        assert.equal(await candidates.getByRole("button").count(), 1);
        if (screenshots)
          await japanese.page.screenshot({ path: `${screenshots}-ja.png` });
        await japanese.panel
          .getByRole("button", { name: "閉じる" })
          .press("Enter");
        assert.equal(
          await japanese.opener.evaluate(
            (button) => document.activeElement === button,
          ),
          true,
        );

        await japanese.search("@Inject Catalog catalog;");
        await bean.click();
        await japanese.expectPosition(servicePath, 3);
        await japanese.page.close();
        japanese = await open("ja", 1360);

        await japanese.editor
          .locator(".view-line")
          .filter({ hasText: "Catalog catalog;" })
          .click();
        await japanese.page.keyboard.press("End");
        await japanese.page.keyboard.insertText(" // draft");
        const beforeDraftSearch = searches;
        await japanese.search("Catalog catalog; // draft");
        await japanese.panel
          .getByText("変更を保存してから再検索してください。")
          .waitFor();
        assert.equal(searches, beforeDraftSearch);
        assert.equal(
          await service.api.read(session.id, consumerPath),
          consumer,
        );
        await japanese.page.close();
        japanese = await open("ja", 1360);

        try {
          delay = true;
          await japanese.search("@Inject Catalog catalog;");
          await delayed.wait().catch(async (error: unknown) => {
            throw Error(
              "検索開始後の表示: " + (await japanese.panel.textContent()),
              { cause: error },
            );
          });
          await japanese.page
            .getByRole("button", { name: /Other session/ })
            .click();
          await japanese.panel.waitFor({ state: "detached" });
          await cancelled.wait();
          const current = await japanese.page.evaluate(() =>
            JSON.parse(localStorage.getItem("current") ?? "null"),
          );
          assert.equal(current, second.id);
        } finally {
          delay = false;
          release.resolve();
        }
        await delivered.wait();
        await japanese.page.waitForFunction(
          (requestId) => Reflect.get(window, "lastCdiResponse") === requestId,
          delayedRequestId,
        );
        assert.equal(await japanese.panel.count(), 0);
        await japanese.page.close();

        const english = await open("en", 970);
        const factory = english.panel.getByRole("button", {
          name: /sample\.ArchivedFactory#archive.*Depends on bean discovery/,
        });
        await english.search(/Named\("archive-/u);
        await factory.waitFor();
        const requiredQualifier = english.panel.getByText(
          `@Named(${JSON.stringify(namedValue)})`,
          { exact: true },
        );
        await requiredQualifier.waitFor();
        if (screenshots)
          await english.page.screenshot({ path: `${screenshots}-en.png` });
        assert.equal(
          await english.panel.evaluate(
            (element) => element.scrollWidth <= element.clientWidth,
          ),
          true,
          "候補パネルに横スクロールが出ない",
        );
        for (const row of [requiredQualifier, factory]) {
          assert.equal(
            await row.evaluate((element) => {
              const view = element.closest("section")?.getBoundingClientRect();
              const bounds = element.getBoundingClientRect();
              return (
                view && bounds.top >= view.top && bounds.bottom <= view.bottom
              );
            }),
            true,
            "長い qualifier と候補のパスが最初から見える",
          );
        }
        assert.equal(
          await requiredQualifier.textContent(),
          `@Named(${JSON.stringify(namedValue)})`,
        );
        const checkout = service.store.get(session.id).cwd;
        await writeFile(
          join(checkout, producerPath),
          "// changed after search\n" + producer,
        );
        await factory.click();
        await english.panel
          .getByRole("alert")
          .getByText(/Java files in this scope changed/)
          .waitFor();
        assert.equal(await english.selectedFile(), consumerPath);
        await english.panel
          .getByRole("button", { name: "Search again" })
          .click();
        await factory.click();
        await english.expectPosition(producerPath, 6);
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
    } finally {
      await service.shutdown();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
