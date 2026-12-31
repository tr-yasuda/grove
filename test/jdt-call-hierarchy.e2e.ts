import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const executable = process.env.GROVE_TEST_JDTLS;
const configuration =
  executable &&
  (process.env.GROVE_TEST_JDTLS_CONFIG ??
    join(dirname(dirname(executable)), "config_linux"));
const path = "library/src/Calculator.java";
const source = `class Calculator {
    static int total(int price) {
        return Math.abs(doubleIt(price));
    }
    static int doubleIt(int n) { return n * 2; }
    static int total(String other) { return 0; }
}
`;
const orders = `class Orders {
    static int order() {
        return Calculator.total(1) + Calculator.total(2);
    }
    static int extra() { return Calculator.total("two"); }
}
`;
const description =
  "<projectDescription><name>Library</name><buildSpec><buildCommand><name>org.eclipse.jdt.core.javabuilder</name></buildCommand></buildSpec><natures><nature>org.eclipse.jdt.core.javanature</nature></natures></projectDescription>";
const classpath =
  '<classpath><classpathentry kind="src" path="src"/><classpathentry kind="con" path="org.eclipse.jdt.launching.JRE_CONTAINER"/><classpathentry kind="output" path="bin"/></classpath>';

test(
  "実 JDT LS で呼び出しを両方向にたどり、選んだ呼び出し位置を開く",
  {
    skip: !executable || !configuration,
    timeout: 85_000,
  },
  async () => {
    assert.ok(executable && configuration);
    const root = await mkdtemp(join(tmpdir(), "grove-jdt-calls-"));
    process.env.ADE_WORKTREES = join(root, "worktrees");
    const service = new Service(join(root, "profile.sqlite"), () => {});
    try {
      const browser = await launchChromium();
      try {
        for (const locale of ["ja", "en"] as const) {
          const ja = locale === "ja";
          const repo = join(root, locale + "-repo");
          await mkdir(join(repo, "library/src"), { recursive: true });
          await writeFile(join(repo, path), source);
          await writeFile(join(repo, "library/.project"), description);
          await writeFile(join(repo, "library/.classpath"), classpath);
          await writeFile(join(repo, "library/src/Orders.java"), orders);
          await writeFile(
            join(repo, "library/src/App.java"),
            "class App { int run() { return Orders.order(); } }\n",
          );
          const git = (...args: string[]) =>
            execFileSync("git", args, { cwd: repo });
          git("init", "-q");
          git("add", ".");
          git(...testGitIdentity, "commit", "-qm", "Initial");
          const session = await service.api.create(
            repo,
            "Calculator " + locale,
          );
          const copiedConfiguration = join(root, locale + "-config");
          await cp(configuration, copiedConfiguration, { recursive: true });
          const args = [
            "--jvm-arg=-Duser.home=" + join(root, locale + "-home"),
            "-configuration",
            copiedConfiguration,
            "-data",
            join(root, locale + "-data"),
          ];

          const page = await browser.newPage({
            viewport: ja
              ? { width: 1360, height: 840 }
              : { width: 1000, height: 720 },
          });
          try {
            page.setDefaultTimeout(18_000);
            const pageErrors: string[] = [];
            page.on("pageerror", (error) => pageErrors.push(error.message));
            let requests = 0;
            await page.exposeFunction(
              "invoke",
              async (key: string, ...args: unknown[]) => {
                if (key === "languageServerCallHierarchy") requests++;
                return dispatchDesktopRequest(
                  {
                    ...service.api,
                    choose: async () => undefined,
                    flushDraftStorage: () => {},
                    reloadRenderer: async () => {},
                    setDialogLanguage: () => {},
                    pluginCatalog: async () => "",
                    terminal: async () => {},
                    input: () => {},
                    terminalDrained: () => {},
                  },
                  key,
                  args,
                );
              },
            );
            await page.addInitScript(
              ({ id, path, locale }) => {
                localStorage.setItem("grove.locale", locale);
                localStorage.setItem("current", JSON.stringify(id));
                localStorage.setItem("editing", "true");
                localStorage.setItem("selected", JSON.stringify(path));
                const invoke: Window["grove"]["invoke"] = Reflect.get(
                  window,
                  "invoke",
                );
                window.grove = { invoke, on: () => () => {} };
              },
              { id: session.id, path, locale },
            );
            await page.goto(
              new URL("../dist/index.html", import.meta.url).href,
            );
            await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
            const title = ja ? "言語サーバー" : "Language server";
            const panel = page.getByRole("region", {
              name: title,
              exact: true,
            });
            const toolbar = page.getByRole("button", {
              name: title,
              exact: true,
            });
            await toolbar.click();
            const configure = ja
              ? "言語サーバーを設定"
              : "Configure language server";
            await panel.getByRole("button", { name: configure }).click();
            const settings = page.getByRole("dialog", { name: configure });
            await settings
              .getByRole("checkbox", { name: "Eclipse JDT LS" })
              .check();
            await settings
              .getByRole("textbox", {
                name: ja
                  ? "実行ファイルの絶対パス"
                  : "Executable absolute path",
              })
              .fill(executable);
            await settings
              .getByRole("textbox", {
                name: ja
                  ? "引数（JSON 文字列の配列）"
                  : "Arguments (JSON array of strings)",
              })
              .fill(JSON.stringify(args));
            await settings
              .getByRole("button", {
                name: ja ? "実行内容を確認" : "Review launch",
              })
              .click();
            const launch = page.getByRole("dialog", {
              name: ja
                ? "言語サーバーの起動を確認"
                : "Confirm language server launch",
            });
            await launch.getByText(session.cwd, { exact: true }).waitFor();
            await launch
              .getByRole("button", {
                name: ja ? "標準入出力で起動" : "Launch over stdio",
              })
              .click();
            await panel
              .getByText(ja ? "接続済み" : "Connected", { exact: true })
              .waitFor();
            await panel
              .getByRole("button", {
                name: ja ? "増分ビルドを確認" : "Review incremental build",
              })
              .waitFor();
            const host = page.locator('.gc-file-host[aria-busy="false"]');
            await host.locator(".view-line").first().click();
            await page.keyboard.press("Control+Home");
            await page.keyboard.press("ArrowDown");
            await page.keyboard.press("Home");
            await page.keyboard.press("Control+ArrowRight");
            await page.keyboard.press("Control+ArrowRight");
            await page.keyboard.press("ArrowRight");
            await page.keyboard.press("ArrowRight");
            const hierarchy = ja ? "呼び出し階層" : "Call hierarchy";
            assert.equal(requests, 0);
            await panel
              .getByRole("button", { name: hierarchy, exact: true })
              .click();
            const expand = (name: string) =>
              page.getByRole("button", {
                name: new RegExp(
                  (ja ? "" : "Expand ") + name + ".*" + (ja ? "を展開" : ""),
                ),
              });
            const site = (position: string) =>
              page.getByRole("button", {
                name: (ja ? "呼び出し箇所 " : "Call site ") + position,
                exact: true,
              });
            await expand("total").click();
            const first = site("library/src/Orders.java:3:27");
            const second = site("library/src/Orders.java:3:49");
            await first.waitFor();
            await second.waitFor();
            assert.equal(await expand("extra").count(), 0);
            assert.equal(requests, 2);
            await expand("order").click();
            await site("library/src/App.java:1:39").waitFor();
            assert.equal(requests, 3);
            const screenshot = process.env.GROVE_JDT_CALL_SCREENSHOTS;
            if (screenshot)
              await page.screenshot({
                path: `${screenshot}-${locale}-incoming.png`,
              });
            await page
              .getByRole("button", {
                name: ja ? "呼び出し先" : "Callees",
                exact: true,
              })
              .click();
            await expand("total").click();
            await site("library/src/Calculator.java:3:25").waitFor();
            await site("library/src/Calculator.java:3:16").waitFor();
            await expand("doubleIt").waitFor();
            if (screenshot)
              await page.screenshot({
                path: `${screenshot}-${locale}-outgoing.png`,
              });
            await page
              .getByRole("button", {
                name: ja ? "呼び出し元" : "Callers",
                exact: true,
              })
              .click();
            await second.waitFor();
            assert.equal(requests, 4);
            await second.click();
            const open = page.getByRole("button", {
              name: ja ? "呼び出し箇所を開く" : "Open call site",
              exact: true,
            });
            await open.waitFor();
            const preview = page.getByRole("region", {
              name: ja ? "呼び出し行のプレビュー" : "Call line preview",
            });
            assert.equal(
              await preview.locator("mark").textContent(),
              "total(2)",
            );
            assert.equal(
              await preview.evaluate(
                (element) => document.activeElement === element,
              ),
              true,
            );
            if (screenshot)
              await page.screenshot({
                path: `${screenshot}-${locale}-preview.png`,
              });
            await open.click();
            await host
              .locator(".view-line")
              .filter({ hasText: "Calculator.total(2)" })
              .waitFor();
            await host.locator(".monaco-editor.focused").waitFor();
            await page.keyboard.insertText("/*here*/");
            await host
              .locator(".view-line")
              .filter({ hasText: "Calculator./*here*/total(2)" })
              .waitFor();
            await page.keyboard.press("Control+z");
            await page.keyboard.press("ArrowRight");
            if (!(await panel.isVisible())) await toolbar.click();
            await panel
              .getByRole("button", { name: hierarchy, exact: true })
              .click();
            await expand("total").click();
            await second.waitFor();
            await first.waitFor();
            assert.equal(await expand("extra").count(), 0);
            assert.equal(
              await readFile(
                join(session.cwd, "library/src/Orders.java"),
                "utf8",
              ),
              orders,
            );
            assert.equal(
              await readFile(join(session.cwd, path), "utf8"),
              source,
            );
            const status = service.api.languageServerStatus(session.id);
            assert.ok(status);
            await service.api.languageServerStop(session.id, status.id);
            assert.deepEqual(pageErrors, []);
          } finally {
            await page.close();
          }
        }
      } finally {
        await browser.close();
      }
    } finally {
      await service.shutdown();
      service.store.db.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);
