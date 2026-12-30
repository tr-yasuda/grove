import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const javaRoot = "orders/src/main/java/example";
const originPath = `${javaRoot}/Audit.java`;
const sharedPath = `${javaRoot}/shared/CommonPointcuts.java`;
const advice =
  '    @Before("local() and ( not example.shared.CommonPointcuts.excluded())")';
const origin = `package example;
import org.aspectj.lang.annotation.Before;
import org.aspectj.lang.annotation.Pointcut;

class Audit {
    @Pointcut("execution(* example.Order.save())")
    private void local() {}

${advice}
    void audit() {}
}
`;
const shared = `package example.shared;
import org.aspectj.lang.annotation.Pointcut;

public class CommonPointcuts {
    @Pointcut("within(example.audit..*)")
    public void excluded() {}
}
`;

test(
  "日本語と英語でポイントカットを開き、変更された移動先を再検索する",
  {
    timeout: 60_000,
    skip: jdkCompilerAvailable() ? false : "JDK 17 以降が必要です。",
  },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-pointcuts-browser-"));
    const repository = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    try {
      for (const [path, content] of [
        [originPath, origin],
        [sharedPath, shared],
      ]) {
        await mkdir(dirname(join(repository, path)), { recursive: true });
        await writeFile(join(repository, path), content);
      }
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      const session = await service.create(repository, "Spring AOP");
      const screenshots = process.env.GROVE_SPRING_POINTCUTS_SCREENSHOTS;
      const browser = await launchChromium();
      try {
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
        const errors: string[] = [];
        let changeDestination = false;
        for (const locale of ["ja", "en"] as const) {
          const japanese = locale === "ja";
          const page = await browser.newPage({
            viewport: { width: japanese ? 1320 : 780, height: 800 },
          });
          page.setDefaultTimeout(12_000);
          page.on("pageerror", (error) => errors.push(error.message));
          await page.exposeFunction(
            "invoke",
            async (operation: string, ...args: unknown[]) => {
              const location = args[0];
              if (
                changeDestination &&
                operation === "readWorktreeLocation" &&
                location &&
                typeof location === "object" &&
                "path" in location &&
                location.path === sharedPath
              ) {
                changeDestination = false;
                await writeFile(
                  join(session.cwd, sharedPath),
                  shared.replace("    @Pointcut", "\n    @Pointcut"),
                );
              }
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
                invoke: (operation: string, ...args: unknown[]) =>
                  Reflect.get(window, "invoke")(operation, ...args),
                on: () => () => {},
              });
            },
            { id: session.id, path: originPath, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          const editor = page.locator('.gc-file-host[aria-busy="false"]');
          const currentFile = () =>
            page.evaluate(() =>
              JSON.parse(localStorage.getItem("selected") ?? "null"),
            );
          const title = japanese
            ? "ポイントカットの宣言を開く"
            : "Open pointcut declaration";
          const action = page.getByRole("button", { name: title, exact: true });
          const panel = page.getByRole("region", { name: title });
          async function selectReference(name: string) {
            await editor
              .locator(".view-line")
              .filter({ hasText: '@Before("local()' })
              .click();
            await page.keyboard.press("End");
            const column = advice.indexOf(name) + 2;
            for (let offset = advice.length; offset > column; offset--)
              await page.keyboard.press("ArrowLeft");
            await page
              .getByRole("button", {
                name: japanese ? "このファイルの操作" : "Actions for this file",
                exact: true,
              })
              .click();
            await page
              .getByRole("searchbox", {
                name: japanese ? "ファイルの操作を検索" : "Search file actions",
              })
              .fill(japanese ? "spring pointcut" : "ポイントカット");
          }
          await selectReference(japanese ? "local()" : "excluded()");
          if (screenshots)
            await page.screenshot({
              path: `${screenshots}-${locale}-actions.png`,
            });
          if (japanese) {
            await action.press("Enter");
            await editor
              .locator(".active-line-number")
              .getByText("7", { exact: true })
              .waitFor();
            assert.equal(await currentFile(), originPath);
            await editor
              .locator(".monaco-editor.focused .selected-text")
              .first()
              .waitFor();
            await selectReference("excluded()");
            changeDestination = true;
            await action.press("Enter");
            await panel
              .getByRole("alert")
              .filter({ hasText: "検索後に Java ファイルが変わりました。" })
              .waitFor();
            assert.equal(await currentFile(), originPath);
            if (screenshots)
              await page.screenshot({ path: `${screenshots}-ja-stale.png` });
            await panel
              .getByRole("button", { name: "閉じる", exact: true })
              .click();
            assert(
              await action.evaluate(
                (button) => button === document.activeElement,
              ),
            );
            await selectReference("excluded()");
          }
          await action.press("Enter");
          await editor
            .locator(".active-line-number")
            .getByText("7", { exact: true })
            .waitFor();
          assert.equal(await currentFile(), sharedPath);
          await editor
            .locator(".monaco-editor.focused .selected-text")
            .first()
            .waitFor();
          if (screenshots)
            await page.screenshot({
              path: `${screenshots}-${locale}-target.png`,
            });
          await page.close();
        }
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
