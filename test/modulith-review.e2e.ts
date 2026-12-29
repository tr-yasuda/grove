import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const orders = "retail  app/src/main/java/demo/orders/package-info.java";
const ordersLabel =
  "retail\\u0020\\u0020app/src/main/java/demo/orders/package-info.java";
const inventory = "app/src/main/java/demo/inventory/package-info.java";
const annotationPackage = "org.springframework.modulith";
const changed = `// Add a new first line in the worktree.
@${annotationPackage}.ApplicationModule(
  allowedDependencies = {}, type = ApplicationModule.Type.OPEN
)
package demo.orders;
import ${annotationPackage}.ApplicationModule;
`;

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

async function write(cwd: string, path: string, content: string) {
  await mkdir(join(cwd, path, ".."), { recursive: true });
  await writeFile(join(cwd, path), content);
}

test(
  "レビューから境界宣言を比較し、削除した宣言と作業ツリーの正しい行を開く",
  {
    skip: !jdkCompilerAvailable(),
  },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-modulith-browser-"));
    const repo = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    const browser = await launchChromium();
    try {
      await write(
        repo,
        orders,
        `@${annotationPackage}.ApplicationModule(id = "purchase")
package demo.orders;
`,
      );
      await write(
        repo,
        inventory,
        `@${annotationPackage}.NamedInterface("stock")
package demo.inventory;
`,
      );
      git(repo, "init", "-qb", "main", "--template=");
      git(repo, "add", ".");
      git(repo, ...testGitIdentity, "commit", "-qm", "initial boundaries");
      const handlers = {
        ...service.api,
        flushDraftStorage: () => {},
        reloadRenderer: async () => {},
        setDialogLanguage: () => {},
        pluginCatalog: async () => "[]",
        choose: async () => undefined,
        terminal: async () => {},
        input: () => {},
        terminalDrained: () => {},
      };
      for (const locale of ["ja", "en"] as const) {
        const label = <T>(ja: T, en: T) => (locale === "ja" ? ja : en);
        const session = await service.api.create(repo, "Spring Modulith");
        await write(session.cwd, orders, changed);
        await rm(join(session.cwd, inventory));
        const target = (await service.api.inspect(session.id)).rev;
        const page = await browser.newPage({
          viewport: { width: label(1360, 760), height: 850 },
        });
        page.setDefaultTimeout(8_000);
        const pageErrors: string[] = [];
        page.on("pageerror", (error) => pageErrors.push(error.message));
        const releaseSource = deferred<void>();
        let holdNextSource = false;
        await page.exposeFunction(
          "invoke",
          async (method: string, ...args: unknown[]) => {
            if (method === "springModulithSource" && holdNextSource) {
              holdNextSource = false;
              const source = await dispatchDesktopRequest(
                handlers,
                method,
                args,
              );
              await releaseSource.promise;
              return source;
            }
            return dispatchDesktopRequest(handlers, method, args);
          },
        );
        await page.addInitScript(
          ({ id, locale }) => {
            localStorage.setItem("grove.locale", locale);
            localStorage.setItem("current", JSON.stringify(id));
            window.grove = {
              invoke: (...args) => window.invoke(...args),
              on: (callback) => {
                const listener = (event: Event) =>
                  callback((event as CustomEvent<string>).detail);
                window.addEventListener("grove-fixture-updated", listener);
                return () =>
                  window.removeEventListener("grove-fixture-updated", listener);
              },
            };
          },
          { id: session.id, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const title = label(
          "Spring Modulith の境界宣言",
          "Spring Modulith boundary declarations",
        );
        const control = page.getByRole("button", { name: title, exact: true });
        await control.click();
        const dialog = page.getByRole("dialog", { name: title });
        await dialog
          .getByRole("button", {
            name: label("宣言を比較", "Compare declarations"),
          })
          .click();
        await dialog
          .getByText(
            label("この宣言での制限なし", "No limit from this declaration"),
            { exact: true },
          )
          .waitFor();
        await dialog
          .getByText(
            label(
              "空の配列（他モジュールへの許可なし）",
              "Empty array (no other modules allowed by this declaration)",
            ),
            { exact: true },
          )
          .waitFor();
        await dialog.getByText("OPEN", { exact: true }).waitFor();
        assert.equal(
          await dialog.getByText("CLOSED", { exact: true }).count(),
          1,
        );
        const removedDeclaration = dialog.getByRole("button", {
          name: `${label("比較元", "Baseline")} · ${inventory}:1`,
        });
        const currentDeclaration = dialog.getByRole("button", {
          name: `${label("作業ツリー", "Worktree")} · ${ordersLabel}:2`,
        });
        const source = dialog.getByRole("region", {
          name: label("宣言のソース", "Declaration source"),
        });
        await removedDeclaration.click();
        await source
          .getByText(`@${annotationPackage}.NamedInterface("stock")`, {
            exact: true,
          })
          .waitFor();
        assert.equal(
          await source.getByText(session.base, { exact: true }).count(),
          1,
        );
        await currentDeclaration.click();
        await source
          .getByText(
            /allowedDependencies = \{\}, type = ApplicationModule.Type.OPEN/,
          )
          .waitFor();
        assert.equal(
          await source.getByText(target, { exact: true }).count(),
          1,
        );
        if (process.env.GROVE_MODULITH_SCREENSHOTS)
          await page.screenshot({
            path: join(
              process.env.GROVE_MODULITH_SCREENSHOTS,
              `modulith-${locale}.png`,
            ),
          });
        assert.equal(
          await source.getByText(`${ordersLabel}:2`, { exact: true }).count(),
          1,
        );
        holdNextSource = true;
        await currentDeclaration.click();
        await source
          .getByText(label("宣言を読み込み中…", "Loading declaration…"))
          .waitFor();
        await page.keyboard.press("Shift+Tab");
        const nextControl = await dialog
          .locator("button:focus")
          .elementHandle();
        releaseSource.resolve();
        await source
          .getByText(
            /allowedDependencies = \{\}, type = ApplicationModule.Type.OPEN/,
          )
          .waitFor();
        assert.equal(
          await nextControl.evaluate(
            (element) => element === document.activeElement,
          ),
          true,
        );
        await nextControl.dispose();
        await write(session.cwd, orders, "\n" + changed);
        await currentDeclaration.click();
        await dialog
          .getByRole("alert")
          .filter({
            hasText: label(
              "作業ツリーのファイルが変わりました",
              "The worktree file changed",
            ),
          })
          .waitFor();
        assert.equal(await source.getByText(/allowedDependencies/).count(), 0);
        await source
          .getByRole("button", {
            name: label("比較時の Git 版を開く", "Open compared Git snapshot"),
          })
          .click();
        await source
          .getByText(label("比較時の Git 版", "Compared Git snapshot"), {
            exact: false,
          })
          .waitFor();
        await source
          .getByText(
            /allowedDependencies = \{\}, type = ApplicationModule.Type.OPEN/,
          )
          .waitFor();
        const previousControl = await control.elementHandle();
        const updated = (await service.api.inspect(session.id)).rev;
        service.store.point(session.id, updated, "After");
        await page.evaluate(
          (id) =>
            window.dispatchEvent(
              new CustomEvent("grove-fixture-updated", { detail: id }),
            ),
          session.id,
        );
        await dialog
          .getByText(
            label(
              "レビューの版が更新されました",
              "The review versions changed",
            ),
            { exact: false },
          )
          .waitFor();
        assert.equal(
          await source.getByText(target, { exact: true }).count(),
          1,
        );
        assert.equal(
          await source.evaluate(
            (element) => element === document.activeElement,
          ),
          true,
        );
        assert.equal(
          await control.evaluate(
            (element, previous) => element === previous,
            previousControl,
          ),
          true,
        );
        await previousControl.dispose();
        await page.keyboard.press("Escape");
        assert.equal(
          await control.evaluate(
            (element) => element === document.activeElement,
          ),
          true,
        );
        await page
          .getByTitle(label("変更を再読み込み", "Refresh changes"))
          .click();
        await page
          .getByRole("combobox", { name: label("比較先", "To") })
          .selectOption(target);
        await control.click();
        await dialog
          .getByRole("button", {
            name: label("宣言を比較", "Compare declarations"),
          })
          .click();
        await dialog
          .getByRole("button", {
            name: `${label("比較先", "Target")} · ${ordersLabel}:2`,
          })
          .click();
        await source.getByText(target, { exact: true }).waitFor();
        await page.keyboard.press("Escape");
        await page
          .getByRole("combobox", { name: label("比較先", "To") })
          .selectOption("");
        await control.click();
        await dialog
          .getByRole("button", {
            name: label("宣言を比較", "Compare declarations"),
          })
          .click();
        await dialog
          .getByRole("button", {
            name: `${label("作業ツリー", "Worktree")} · ${ordersLabel}:3`,
          })
          .click();
        await source
          .getByText(
            /allowedDependencies = \{\}, type = ApplicationModule.Type.OPEN/,
          )
          .waitFor();
        assert.deepEqual(pageErrors, []);
        assert.equal(git(session.cwd, "diff", "--cached"), "");
        assert.equal(git(repo, "status", "--porcelain"), "");
        await page.close();
      }
    } finally {
      await browser.close();
      await service.shutdown();
      service.store.db.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
