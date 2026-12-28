import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const repositoryPath = "src/main/java/shop/CustomerRepository.java";
const customerPath = "src/main/java/shop/Customer.java";
const addressPath = "src/main/java/shop/Address.java";
const repositorySource = `package shop;
import org.springframework.data.jpa.repository.JpaRepository;

interface CustomerRepository extends JpaRepository<Customer, Long> {
  Customer findByAddressZipCode(String zipCode);
  Customer findByAddress_ZipCode(String zipCode);
}
`.replace("\n", "\r\n");
const customerSource = `package shop;
class Customer {
  Address address;
  String nickname,
    /* ZIP code */ addressZipCode;
}
`;
const addressSource = `package shop;
class Address {
  String zipCode;
}
`;

test(
  "Spring Data JPA の直接・ネストしたプロパティを開き、検索後の変更を検出する",
  {
    timeout: 60_000,
    skip: jdkCompilerAvailable()
      ? false
      : "JDK 17 以降の jdk.compiler が必要です。",
  },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-spring-repository-"));
    const repository = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    try {
      for (const [path, source] of [
        [repositoryPath, repositorySource],
        [customerPath, customerSource],
        [addressPath, addressSource],
      ]) {
        await mkdir(dirname(join(repository, path)), { recursive: true });
        await writeFile(join(repository, path), source);
      }
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      const session = await service.create(repository, "Spring Data JPA");
      const browser = await launchChromium();
      try {
        const errors: string[] = [];
        const screenshots = process.env.GROVE_SPRING_REPOSITORY_SCREENSHOTS;
        let holdNavigation = false;
        const finishNavigation = deferred<void>();
        async function open(locale: "ja" | "en", width: number) {
          const page = await browser.newPage({
            viewport: { width, height: 800 },
          });
          page.setDefaultTimeout(12_000);
          page.on("pageerror", (error) => errors.push(error.message));
          await page.exposeFunction(
            "invoke",
            (operation: string, ...args: unknown[]) =>
              dispatchDesktopRequest(
                {
                  ...service.api,
                  readWorktreeLocation: async (location) => {
                    if (holdNavigation && location.javaSnapshot)
                      await finishNavigation.promise;
                    return service.api.readWorktreeLocation(location);
                  },
                  choose: async () => undefined,
                  terminal: async () => {},
                  input: () => {},
                  terminalDrained: () => {},
                  flushDraftStorage: () => {},
                  reloadRenderer: async () => {},
                  setDialogLanguage: () => {},
                  pluginCatalog: async () => "",
                },
                operation,
                args,
              ),
          );
          await page.addInitScript(
            ({ id, path, locale }) => {
              localStorage.setItem("current", JSON.stringify(id));
              localStorage.setItem("selected", JSON.stringify(path));
              localStorage.setItem("editing", "true");
              localStorage.setItem("grove.locale", locale);
              let repositoryReads = 0;
              Reflect.set(window, "grove", {
                invoke: async (operation: string, ...args: unknown[]) => {
                  if (
                    operation === "readWorktreeLocation" &&
                    args[0] &&
                    typeof args[0] === "object" &&
                    Reflect.get(args[0], "javaSnapshot")
                  ) {
                    Reflect.set(window, "repositoryReads", ++repositoryReads);
                  }
                  return Reflect.get(window, "invoke")(operation, ...args);
                },
                on: () => () => {},
              });
            },
            { id: session.id, path: repositoryPath, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          const editor = page.locator('.gc-file-host[aria-busy="false"]');
          await editor
            .locator(".view-line")
            .filter({
              hasText: "findByAddressZipCode",
            })
            .waitFor();
          const title = locale === "ja" ? "JPA の宣言" : "JPA declarations";
          const opener = page.getByRole("button", { name: title });
          await opener.click();
          const drawer = page.getByRole("region", { name: title });
          const search = drawer.getByRole("button", {
            name:
              locale === "ja"
                ? "派生クエリのプロパティを調べる"
                : "Find derived query properties",
          });
          await search.click();
          return { page, editor, drawer, opener, search };
        }

        const japanese = await open("ja", 1380);
        const directProperty = japanese.drawer.getByRole("button", {
          name: `addressZipCode · ${customerPath}（5 行）`,
        });
        await directProperty.waitFor();
        if (screenshots)
          await japanese.page.screenshot({ path: `${screenshots}-ja.png` });
        await directProperty.click();
        await japanese.editor
          .locator(".line-numbers.active-line-number")
          .filter({
            hasText: /^5$/,
          })
          .waitFor();
        await japanese.editor.locator(".monaco-editor.focused").waitFor();
        await japanese.editor
          .locator(".view-line")
          .filter({
            hasText: "/* ZIP code */ addressZipCode;",
          })
          .waitFor();
        assert.equal(
          await japanese.page.evaluate(() =>
            JSON.parse(localStorage.getItem("selected") ?? "null"),
          ),
          customerPath,
        );
        assert.equal(
          await service.api.read(session.id, repositoryPath),
          repositorySource,
        );
        await japanese.page.close();

        const english = await open("en", 960);
        const zipCode = english.drawer.getByRole("button", {
          name: `zipCode · ${addressPath} (line 3)`,
        });
        await zipCode.waitFor();
        await writeFile(
          join(session.cwd, customerPath),
          `// edited elsewhere
${customerSource}`,
        );
        await zipCode.click();
        await english.drawer
          .getByRole("alert")
          .getByText(
            "Java files in the search scope changed. Find derived query properties again.",
          )
          .waitFor();
        assert.equal(
          await english.page.evaluate(() =>
            JSON.parse(localStorage.getItem("selected") ?? "null"),
          ),
          repositoryPath,
        );
        if (screenshots)
          await english.page.screenshot({
            path: `${screenshots}-en-stale.png`,
          });
        await english.search.click();
        await zipCode.waitFor();
        const address = english.drawer.getByRole("button", {
          name: `address · ${customerPath} (line 4)`,
        });
        await address.waitFor();
        assert(
          await address.evaluate(
            (button) => button.scrollWidth <= button.clientWidth,
          ),
        );
        if (screenshots)
          await english.page.screenshot({ path: `${screenshots}-en.png` });
        holdNavigation = true;
        try {
          const before = await english.page.evaluate(() =>
            Reflect.get(window, "repositoryReads"),
          );
          await zipCode.click();
          assert.equal(await zipCode.getAttribute("aria-disabled"), "true");
          if (screenshots)
            await english.page.screenshot({
              path: `${screenshots}-en-opening.png`,
            });
          const after = await zipCode.evaluate((link) => {
            if (!(link instanceof HTMLButtonElement))
              throw Error("プロパティへのボタンが見つかりません。");
            link.click();
            link.click();
            return Reflect.get(window, "repositoryReads");
          });
          assert.equal(after - before, 1);
        } finally {
          finishNavigation.resolve();
        }
        await english.editor
          .locator(".line-numbers.active-line-number")
          .filter({
            hasText: /^3$/,
          })
          .waitFor();
        await english.editor
          .locator(".view-line")
          .filter({ hasText: "String zipCode;" })
          .waitFor();
        await english.editor.locator(".monaco-editor.focused").waitFor();
        assert.equal(
          await english.page.evaluate(() =>
            JSON.parse(localStorage.getItem("selected") ?? "null"),
          ),
          addressPath,
        );
        if (screenshots)
          await english.page.screenshot({
            path: `${screenshots}-en-opened.png`,
          });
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
