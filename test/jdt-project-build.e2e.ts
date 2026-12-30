import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const executable = process.env.GROVE_TEST_JDTLS;
const configuration =
  executable &&
  (process.env.GROVE_TEST_JDTLS_CONFIG ??
    join(dirname(dirname(executable)), "config_linux"));
const path = "library/src/Calculator.java";
const output = "library/bin/Calculator.class";
const source = "class Calculator { int value = 42; }\n";
const description =
  "<projectDescription><name>Library</name><buildSpec><buildCommand><name>org.eclipse.jdt.core.javabuilder</name></buildCommand></buildSpec><natures><nature>org.eclipse.jdt.core.javanature</nature></natures></projectDescription>";
const classpath =
  '<classpath><classpathentry kind="src" path="src"/><classpathentry kind="con" path="org.eclipse.jdt.launching.JRE_CONTAINER"/><classpathentry kind="output" path="bin"/></classpath>';

test(
  "実 JDT LS が承認後に選んだ Java プロジェクトをビルドする",
  {
    skip: !executable || !configuration,
    timeout: 85_000,
  },
  async () => {
    assert.ok(executable && configuration);
    const root = await mkdtemp(join(tmpdir(), "grove-jdt-build-browser-"));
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
          await mkdir(join(repo, "unrelated/src"), { recursive: true });
          await writeFile(
            join(repo, "unrelated/src/Other.java"),
            "class Other {}",
          );
          await writeFile(
            join(repo, "unrelated/.project"),
            description.replace(">Library<", ">Other<"),
          );
          await writeFile(join(repo, "unrelated/.classpath"), classpath);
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
          const releaseBuildResult = deferred<void>();
          try {
            page.setDefaultTimeout(18_000);
            const pageErrors: string[] = [];
            page.on("pageerror", (error) => pageErrors.push(error.message));
            let requestedBuilds = 0;
            await page.exposeFunction(
              "invoke",
              async (key: string, ...args: unknown[]) => {
                const confirming = key === "languageServerStartJavaBuild";
                if (confirming) requestedBuilds++;
                const result = await dispatchDesktopRequest(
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
                if (confirming && requestedBuilds === 1)
                  await releaseBuildResult.promise;
                return result;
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
            const review = panel.getByRole("button", {
              name: ja ? "増分ビルドを確認" : "Review incremental build",
            });
            const confirm = page.getByRole("dialog", {
              name: ja
                ? "Java の増分ビルドを確認"
                : "Confirm Java incremental build",
            });
            const start = confirm.getByRole("button", {
              name: ja ? "増分ビルドを実行" : "Build incrementally",
            });

            const existing = join(session.cwd, "library/bin/keep.txt");
            await mkdir(dirname(existing), { recursive: true });
            await writeFile(existing, "work in progress");
            await review.click();
            await panel
              .getByText(
                ja
                  ? "出力先に生成を確認できないファイルがあります。空の専用出力先を指定してください。"
                  : "The output contains entries Grove did not observe being generated. Choose an empty output directory.",
                { exact: true },
              )
              .waitFor();
            assert.equal(requestedBuilds, 0);
            assert.equal(await readFile(existing, "utf8"), "work in progress");
            await rm(existing);

            await review.click();
            await confirm.getByText(path, { exact: true }).waitFor();
            await confirm.getByText(session.cwd, { exact: true }).waitFor();
            await confirm.getByText("library", { exact: true }).waitFor();
            await confirm.getByText("library/bin", { exact: true }).waitFor();
            const screenshot = process.env.GROVE_JDT_BUILD_SCREENSHOTS;
            if (screenshot)
              await page.screenshot({
                path: `${screenshot}-${locale}-confirmation.png`,
              });
            await assert.rejects(readFile(join(session.cwd, output)), {
              code: "ENOENT",
            });
            await page.keyboard.press("Escape");
            await confirm.waitFor({ state: "hidden" });
            assert.equal(
              await review.evaluate(
                (button) => document.activeElement === button,
              ),
              true,
            );
            assert.equal(requestedBuilds, 0);
            await assert.rejects(readFile(join(session.cwd, output)), {
              code: "ENOENT",
            });

            await review.click();
            await start.click();
            const building = panel.getByText(
              ja
                ? "JDT LS が増分ビルドを実行中…"
                : "JDT LS is building incrementally…",
              { exact: true },
            );
            await building.waitFor();
            await toolbar.click();
            await panel.waitFor({ state: "hidden" });
            await toolbar.click();
            await building.waitFor();
            releaseBuildResult.resolve();
            await panel
              .getByText(
                ja
                  ? "JDT LS が増分ビルドの完了を通知しました。"
                  : "JDT LS reported that the incremental build completed.",
                { exact: true },
              )
              .waitFor();
            assert.equal(
              (await readFile(join(session.cwd, output))).readUInt32BE(),
              0xcafebabe,
            );
            await assert.rejects(readFile(join(repo, output)), {
              code: "ENOENT",
            });
            await assert.rejects(
              readFile(join(session.cwd, "unrelated/bin/Other.class")),
              { code: "ENOENT" },
            );
            if (screenshot)
              await page.screenshot({
                path: `${screenshot}-${locale}-result.png`,
              });

            await page.locator(".gc-file-host .view-line").first().click();
            await page.keyboard.press("Control+Home");
            await page.keyboard.press("Shift+End");
            await page.keyboard.insertText(
              "class Calculator { int value = missing(); }",
            );
            assert.equal(await review.isDisabled(), true);
            await page.keyboard.press("Control+s");
            await review.click();
            await start.click();
            await panel
              .getByText(
                ja
                  ? "ビルドでエラーが見つかりました。保存した Java とプロジェクト設定を確認してください。"
                  : "The build reported errors. Check the saved Java and project configuration.",
                { exact: true },
              )
              .waitFor();
            assert.equal(
              (await readFile(join(session.cwd, output))).readUInt32BE(),
              0xcafebabe,
            );

            await writeFile(
              join(session.cwd, "library/.classpath"),
              classpath.replace('path="bin"', 'path="new-bin"'),
            );
            await review.click();
            await panel
              .getByText(
                ja
                  ? "Eclipse の設定が接続時と一致しません。言語サーバーを起動し直してください。"
                  : "The Eclipse configuration differs from the connected server. Restart the language server.",
                { exact: true },
              )
              .waitFor();
            assert.equal(await confirm.isVisible(), false);
            await assert.rejects(
              readFile(join(session.cwd, "library/new-bin/Calculator.class")),
              { code: "ENOENT" },
            );
            await panel
              .getByRole("button", {
                name: ja ? "言語サーバーを停止" : "Stop language server",
              })
              .click();
            await panel
              .getByText(ja ? "未接続" : "Disconnected", { exact: true })
              .waitFor();
            assert.equal(requestedBuilds, 2);
            assert.deepEqual(pageErrors, []);
          } finally {
            releaseBuildResult.resolve();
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
