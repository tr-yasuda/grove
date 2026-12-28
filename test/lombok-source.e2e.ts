import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import { javaRuntime } from "../src/modules/java/runTarget.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const path = "src/Product.java";
const saved = `import lombok.Getter;

@Getter
public class Product {
    private int saved;
}
`;
const rootConfig =
  "config.stopBubbling = true\nlombok.accessors.fluent = true\n";

test(
  "Lombok の生成前後を未保存の Java から比較し、閉じた結果を再表示しない",
  {
    timeout: 90_000,
    skip: !process.env.GROVE_LOMBOK_JAR
      ? "公式 Lombok JAR を GROVE_LOMBOK_JAR に指定してください。"
      : !javaRuntime(["jdk.compiler"])
        ? "JDK 17 以降の jdk.compiler が必要です。"
        : false,
  },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "grove-lombok-browser-"));
    const repository = join(directory, "repository");
    process.env.ADE_WORKTREES = join(directory, "worktrees");
    const service = new Service(":memory:", () => {});
    try {
      await mkdir(join(repository, "src"), { recursive: true });
      await writeFile(join(repository, path), saved);
      await writeFile(join(repository, "lombok.config"), rootConfig);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      const session = await service.create(repository, "Lombok");
      const worktree = service.store.get(session.id).cwd;
      const browser = await launchChromium();
      let responseReady = false;
      const releaseResponse = deferred<void>();
      try {
        const errors: string[] = [];
        let cancelled: string | undefined;
        const requests: string[] = [];
        const handlers = {
          ...service.api,
          lombokSource: async (
            ...args: Parameters<typeof service.api.lombokSource>
          ) => {
            const result = await service.api.lombokSource(...args);
            if (args[3].includes("stale")) {
              responseReady = true;
              await releaseResponse.promise;
            }
            return result;
          },
          cancelLombokSource: (request: string) => {
            cancelled = request;
            return service.api.cancelLombokSource(request);
          },
          choose: async () => undefined,
          terminal: async () => {},
          terminalDrained: () => {},
          input: () => {},
          flushDraftStorage: () => {},
          reloadRenderer: async () => {},
          setDialogLanguage: () => {},
          pluginCatalog: async () => "[]",
        };
        async function openEditor(page: Page, locale: "ja" | "en") {
          page.setDefaultTimeout(15_000);
          page.on("pageerror", (error) => errors.push(error.message));
          await page.exposeFunction("lombokTestStatus", () => ({
            responseReady,
            cancelled,
          }));
          await page.exposeFunction(
            "invoke",
            (operation: string, ...args: unknown[]) => {
              if (operation === "lombokSource" && typeof args[2] === "string")
                requests.push(args[2]);
              return dispatchDesktopRequest(handlers, operation, args);
            },
          );
          await page.addInitScript(
            ({ id, path, locale }) => {
              localStorage.setItem("current", JSON.stringify(id));
              localStorage.setItem("selected", JSON.stringify(path));
              localStorage.setItem("editing", "true");
              localStorage.setItem("grove.locale", locale);
              Reflect.set(window, "grove", {
                invoke: async (operation: string, ...args: unknown[]) => {
                  const response: unknown = await Reflect.get(window, "invoke")(
                    operation,
                    ...args,
                  );
                  if (
                    operation === "lombokSource" &&
                    typeof args[3] === "string" &&
                    args[3].includes("stale")
                  )
                    Reflect.set(window, "groveLombokStaleResponse", true);
                  return response;
                },
                on: () => () => {},
              });
            },
            { id: session.id, path, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
        }
        async function replaceField(page: Page, from: string, to: string) {
          await page
            .locator('.gc-file-host[aria-busy="false"] .view-line')
            .getByText(from, { exact: true })
            .click();
          await page.keyboard.press("Home");
          await page.keyboard.press("Home");
          await page.keyboard.press("Shift+End");
          await page.keyboard.insertText(`    private int ${to};`);
        }
        const ja = await browser.newPage({
          viewport: { width: 1320, height: 780 },
        });
        await openEditor(ja, "ja");
        const opener = ja.getByRole("button", { name: "Lombok の生成結果" });
        const preview = ja.getByRole("dialog", { name: "Lombok の生成結果" });
        await replaceField(ja, "saved", "stale");
        await opener.click();
        await ja.waitForFunction(
          async () =>
            (await Reflect.get(window, "lombokTestStatus")()).responseReady,
        );
        await ja.keyboard.press("Escape");
        await preview.waitFor({ state: "detached" });
        assert(
          await opener.evaluate((button) => button === document.activeElement),
        );
        await ja.waitForFunction(
          async (request) =>
            (await Reflect.get(window, "lombokTestStatus")()).cancelled ===
            request,
          requests[0],
        );
        releaseResponse.resolve();
        await ja.waitForFunction(
          () => Reflect.get(window, "groveLombokStaleResponse") === true,
        );
        assert.equal(await preview.count(), 0);

        await replaceField(ja, "stale", "quantity");
        await opener.click();
        await preview.getByText("生成前", { exact: false }).first().waitFor();
        await preview
          .locator(".modified .view-line")
          .filter({ hasText: /public\s+int\s+quantity\(\)/ })
          .waitFor();
        const before = await preview
          .locator(".original .view-lines")
          .innerText();
        const after = await preview
          .locator(".modified .view-lines")
          .innerText();
        assert.match(before, /@Getter/);
        assert.match(before, /private\s+int\s+quantity/);
        assert.doesNotMatch(after, /@Getter|getQuantity|stale/);
        assert.equal(await service.api.read(session.id, path), saved);
        await preview.getByText(/^Lombok 1\.18\.48 · JDK /).waitFor();
        const screenshots = process.env.GROVE_LOMBOK_SCREENSHOTS;
        if (screenshots) await ja.screenshot({ path: `${screenshots}-ja.png` });

        await writeFile(
          join(worktree, "src", "lombok.config"),
          "config.stopBubbling = true\n",
        );
        const en = await browser.newPage({
          viewport: { width: 600, height: 760 },
        });
        await openEditor(en, "en");
        const openEnglish = en.getByRole("button", {
          name: "Lombok generated source",
        });
        const english = en.getByRole("dialog", {
          name: "Lombok generated source",
        });
        await openEnglish.click();
        await english
          .locator(".modified .view-line")
          .filter({ hasText: /public\s+int\s+getSaved\(\)/ })
          .waitFor();
        assert(
          await english.evaluate(
            (dialog) => dialog.scrollWidth <= dialog.clientWidth,
          ),
        );
        if (screenshots) await en.screenshot({ path: `${screenshots}-en.png` });
        await english.getByRole("button", { name: "Close preview" }).click();

        await writeFile(
          join(worktree, "src", "lombok.config"),
          "import ../example.config\n",
        );
        await openEnglish.click();
        await english
          .getByRole("alert")
          .getByText("lombok.config uses an import.", { exact: false })
          .waitFor();
        assert.equal(await english.locator(".monaco-diff-editor").count(), 0);
        assert.equal(await service.api.read(session.id, path), saved);
        assert.deepEqual(errors, []);
      } finally {
        releaseResponse.resolve();
        await browser.close();
      }
    } finally {
      await service.shutdown();
      service.store.db.close();
      await rm(directory, { force: true, recursive: true });
    }
  },
);
