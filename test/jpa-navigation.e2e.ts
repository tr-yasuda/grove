import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { browserSignal } from "./browserSignal.ts";
import { deferred } from "./deferred.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const operationTimeoutMs = 10_000;

const javaPath = "src/main/java/store/Order.java";
const archiveJavaPath = "archive/src/main/java/store/Order.java";
const ormPath = "src/main/resources/META-INF/orm.xml";
const archiveSource = "package store;\n\n// archived copy\nclass Order {}\n";
const ormSource = `<entity-mappings xmlns="https://jakarta.ee/xml/ns/persistence/orm">
  <package>store</package>
  <entity class="Order" name="From XML" metadata-complete="true">
    <table name="order_archive"/>
  </entity>
</entity-mappings>
`;
const source = `package store;
import jakarta.persistence.Entity;

@Entity(name = "SavedOrder")
class Order {}
`;

test(
  "Chromium で未保存の JPA 宣言と XML を開き、作業ツリーの同名ソースを版で照合する",
  {
    timeout: 90_000,
    skip: jdkCompilerAvailable()
      ? false
      : "JDK 17 以降の jdk.compiler が必要です。",
  },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-jpa-browser-"));
    const repository = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    try {
      for (const [path, content] of [
        [javaPath, source],
        [archiveJavaPath, archiveSource],
        [ormPath, ormSource],
      ]) {
        await mkdir(dirname(join(repository, path)), { recursive: true });
        await writeFile(join(repository, path), content);
      }
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      const session = await service.create(repository, "JPA");
      const browser = await launchChromium();
      try {
        const errors: string[] = [];
        const screenshots = process.env.GROVE_JPA_SCREENSHOTS;
        const holdResult = deferred<void>();
        const delayed = browserSignal(
          "JPA の宣言一覧の応答",
          operationTimeoutMs,
        );
        const cancellationSent = browserSignal(
          "JPA の解析の取消要求",
          operationTimeoutMs,
        );
        const locationRead = browserSignal(
          "移動先の Java ファイルの読み込み",
          operationTimeoutMs,
        );
        const resumeLocation = deferred<void>();
        let delayLocation = false;
        let delayInspection = false;
        let heldRequestId: string | undefined;
        const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
          ...service.api,
          jpaDeclarations: async (...args) => {
            const hold = delayInspection;
            const pending = service.api.jpaDeclarations(...args);
            const result = await (hold ? pending.catch(delayed.fail) : pending);
            if (hold) {
              if (
                result.kind !== "declarations" ||
                !result.declarations.some(
                  (item) =>
                    item.kind === "Entity" && item.name === "DraftOrder",
                )
              )
                delayed.fail(Error("保留対象の DraftOrder がありません。"));
              heldRequestId = args[0];
              delayed.resolve();
              await holdResult.promise;
            }
            return result;
          },
          cancelJpaInspection: (requestId) => {
            service.api.cancelJpaInspection(requestId);
            if (requestId === heldRequestId) cancellationSent.resolve();
          },
          readWorktreeLocation: async (location) => {
            const hold = delayLocation && location.path === archiveJavaPath;
            const pending = service.api.readWorktreeLocation(location);
            const result = await (hold
              ? pending.catch(locationRead.fail)
              : pending);
            if (hold) {
              if (
                !result ||
                !("content" in result) ||
                result.content !== archiveSource
              )
                locationRead.fail(
                  Error("保留したファイルの本文が移動先と異なります。"),
                );
              locationRead.resolve();
              await resumeLocation.promise;
            }
            return result;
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
        async function openEditor(
          page: Page,
          locale: "ja" | "en",
          path = javaPath,
        ) {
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
                    operation === "readWorktreeLocation" &&
                    args[0] &&
                    typeof args[0] === "object" &&
                    Reflect.get(args[0], "path") ===
                      "archive/src/main/java/store/Order.java"
                  )
                    Reflect.set(window, "archiveLocationRead", true);
                  if (
                    operation === "jpaDeclarations" &&
                    typeof args[1] === "string" &&
                    args[1].includes("/* arrived */")
                  )
                    Reflect.set(window, "oldJpaResultReturned", true);
                  return result;
                },
                on: () => () => {},
              });
            },
            { id: session.id, path, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          return page.locator('.gc-file-host[aria-busy="false"]');
        }
        const page = await browser.newPage({
          viewport: { width: 1320, height: 780 },
        });
        const editor = await openEditor(page, "ja");
        await editor
          .locator(".view-line")
          .filter({ hasText: "SavedOrder" })
          .click();
        await page.keyboard.press("Home");
        await page.keyboard.press("Shift+End");
        await page.keyboard.insertText('@Entity(name = "DraftOrder")');
        const opener = page.getByRole("button", { name: "JPA の宣言" });
        await opener.click();
        const panel = page.getByRole("region", { name: "JPA の宣言" });
        const declaration = panel.getByRole("button", {
          name: /@Entity.*store\.Order.*DraftOrder.*4 行/,
        });
        await declaration.waitFor();
        if (screenshots)
          await page.screenshot({ path: `${screenshots}-ja.png` });
        await declaration.click();
        await editor
          .locator(".view-line")
          .filter({ hasText: '@Entity(name = "DraftOrder")' })
          .waitFor();
        await page.keyboard.insertText("/* arrived */ ");
        await editor
          .locator(".view-line")
          .filter({ hasText: '/* arrived */ @Entity(name = "DraftOrder")' })
          .waitFor();
        await panel.waitFor({ state: "detached" });
        assert.equal(await service.api.read(session.id, javaPath), source);
        try {
          delayInspection = true;
          await opener.click();
          await delayed.wait();
          await editor
            .locator(".view-line")
            .filter({ hasText: "DraftOrder" })
            .click();
          await page.keyboard.press("Home");
          await page.keyboard.insertText("// ");
          await panel.waitFor({ state: "detached" });
          await cancellationSent.wait();
          delayInspection = false;
        } finally {
          holdResult.resolve();
        }
        await page.waitForFunction(
          () => Reflect.get(window, "oldJpaResultReturned") === true,
        );
        assert.equal(await panel.count(), 0);
        await page.close();

        const english = await browser.newPage({
          viewport: { width: 960, height: 680 },
        });
        const xmlEditor = await openEditor(english, "en", ormPath);
        await xmlEditor
          .locator(".view-line")
          .filter({ hasText: "metadata-complete" })
          .waitFor();
        const englishOpener = english.getByRole("button", {
          name: "JPA declarations",
        });
        await englishOpener.click();
        const projectPanel = english.getByRole("region", {
          name: "JPA declarations",
        });
        await projectPanel
          .getByRole("button", {
            name: /<entity>.*store\.Order.*From XML.*metadata-complete.*line 3/,
          })
          .waitFor();
        await projectPanel
          .getByRole("button", { name: /<table>.*order_archive.*line 4/ })
          .waitFor();
        await projectPanel
          .getByRole("button", { name: "Search worktree" })
          .click();
        const candidates = projectPanel.getByRole("list", {
          name: "Java source candidates",
        });
        const archive = candidates.getByRole("button", {
          name: `${archiveJavaPath} (line 4)`,
        });
        await archive.waitFor();
        await candidates
          .getByRole("button", { name: `${javaPath} (line 4)`, exact: true })
          .waitFor();
        await projectPanel
          .getByRole("textbox", { name: "Filter declarations" })
          .fill("From XML");
        const xmlEntity = projectPanel.getByRole("button", {
          name: /<entity>.*From XML.*line 3/,
        });
        assert(
          await xmlEntity.evaluate(
            (button) => button.scrollWidth <= button.clientWidth,
          ),
        );
        if (screenshots)
          await english.screenshot({ path: `${screenshots}-en.png` });
        try {
          delayLocation = true;
          await archive.click();
          await locationRead.wait();
          await projectPanel
            .getByRole("button", { name: /<entity>.*From XML.*line 3/ })
            .click();
          delayLocation = false;
        } finally {
          resumeLocation.resolve();
        }
        await english.waitForFunction(
          () => Reflect.get(window, "archiveLocationRead") === true,
        );
        await xmlEditor
          .locator(".view-line")
          .filter({ hasText: "metadata-complete" })
          .waitFor();
        const changedArchive = `// added after inspection\n${archiveSource}`;
        const checkout = service.store.get(session.id).cwd;
        await writeFile(join(checkout, archiveJavaPath), changedArchive);
        await archive.click();
        await projectPanel
          .getByRole("alert")
          .getByText("The file changed or the line is missing. Search again.")
          .waitFor();
        await projectPanel
          .getByRole("button", { name: "Search worktree" })
          .click();
        await candidates
          .getByRole("button", { name: `${archiveJavaPath} (line 5)` })
          .click();
        const archiveEditor = english.locator(
          '.gc-file-host[aria-busy="false"]',
        );
        await archiveEditor
          .locator(".view-line")
          .filter({ hasText: "archived copy" })
          .waitFor();
        await archiveEditor
          .locator(".line-numbers.active-line-number")
          .filter({ hasText: /^5$/ })
          .waitFor();
        await archiveEditor.locator(".monaco-editor.focused").waitFor();
        assert.equal(
          await service.api.read(session.id, archiveJavaPath),
          changedArchive,
        );
        await englishOpener.click();
        await projectPanel
          .getByRole("button", { name: "Search worktree" })
          .click();
        await xmlEntity.click();
        await xmlEditor
          .locator(".view-line")
          .filter({ hasText: "metadata-complete" })
          .waitFor();
        await xmlEditor
          .locator(".line-numbers.active-line-number")
          .filter({ hasText: /^3$/ })
          .waitFor();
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
