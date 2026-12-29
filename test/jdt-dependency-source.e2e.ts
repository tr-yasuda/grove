import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Locator, Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const executable = process.env.GROVE_TEST_JDTLS;
if (!executable) {
  process.stdout.write(
    "GROVE_TEST_JDTLS が未設定のため、実 JDT LS のブラウザー試験をスキップしました。\n",
  );
  process.exit(0);
}
const configuration =
  process.env.GROVE_TEST_JDTLS_CONFIG ??
  join(dirname(dirname(executable)), "config_linux");
const file = "src/Caller.java";
const source = [
  "import library.Library;",
  "",
  "class Caller {",
  "    int value = Library.answer();",
  "    int binary = library.CompiledOnly.answer();",
  "}",
  "",
].join("\n");
const candidate = /library\.jar\/library\/Library\.(java|class):5:23/;
const markers = ["firstArtifact", "secondArtifact"] as const;
const root = await mkdtemp(join(tmpdir(), "grove-jdt-browser-"));
process.env.ADE_WORKTREES = join(root, "worktrees");
const service = new Service(join(root, "profile.sqlite"), () => {});

async function createProject(locale: string, marker: string, value: number) {
  const project = join(root, `${marker}-${locale}`);
  const repo = project + "-repo";
  const fixture = project + "-library";
  await mkdir(join(repo, "src"), { recursive: true });
  await mkdir(join(fixture, "library"), { recursive: true });
  const definition = [
    "package library;",
    "",
    "public class Library {",
    `    // ${marker}`,
    `    public static int answer() { return ${value}; }`,
    "}",
    "",
  ].join("\n");
  const java = join(fixture, "library", "Library.java");
  const compiledOnly = join(fixture, "library", "CompiledOnly.java");
  await writeFile(java, definition);
  await writeFile(
    compiledOnly,
    "package library; public class CompiledOnly { public static int answer() { return 19; } }",
  );
  execFileSync("javac", ["-d", fixture, java, compiledOnly]);
  execFileSync("jar", [
    "cf",
    join(repo, "library.jar"),
    "-C",
    fixture,
    "library/Library.class",
    "-C",
    fixture,
    "library/CompiledOnly.class",
  ]);
  execFileSync("jar", [
    "cf",
    join(repo, "library-sources.jar"),
    "-C",
    fixture,
    "library/Library.java",
  ]);
  await writeFile(join(repo, file), source);
  await writeFile(
    join(repo, ".project"),
    "<projectDescription><name>Consumer</name><buildSpec><buildCommand><name>org.eclipse.jdt.core.javabuilder</name></buildCommand></buildSpec><natures><nature>org.eclipse.jdt.core.javanature</nature></natures></projectDescription>",
  );
  await writeFile(
    join(repo, ".classpath"),
    '<classpath><classpathentry kind="src" path="src"/><classpathentry kind="con" path="org.eclipse.jdt.launching.JRE_CONTAINER"/><classpathentry kind="lib" path="library.jar" sourcepath="library-sources.jar"/><classpathentry kind="output" path="bin"/></classpath>',
  );
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repo, `${marker} ${locale}`);
  const sessionConfig = project + "-config";
  await cp(configuration, sessionConfig, { recursive: true });
  return {
    session,
    args: [
      `--jvm-arg=-Duser.home=${project}-home`,
      "-configuration",
      sessionConfig,
      "-data",
      project + "-data",
    ],
  };
}

async function setCursorOnMethod(page: Page, line = 4) {
  await page.locator(".gc-file-host .view-line").first().click();
  await page.keyboard.press("Control+Home");
  for (let count = 1; count < line; count++)
    await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  for (let count = 0; count < 5; count++)
    await page.keyboard.press("ArrowLeft");
}

async function assertVisibleInViewport(locator: Locator) {
  assert.equal(
    await locator.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return element.contains(
        document.elementFromPoint(
          bounds.left + Math.min(bounds.width / 2, 12),
          bounds.top + bounds.height / 2,
        ),
      );
    }),
    true,
  );
}

try {
  const browser = await launchChromium();
  try {
    for (const locale of ["ja", "en"] as const) {
      const projects = await Promise.all([
        createProject(locale, markers[0], 41),
        createProject(locale, markers[1], 72),
      ]);
      const ja = locale === "ja";
      const page = await browser.newPage({
        viewport: ja
          ? { width: 1360, height: 840 }
          : { width: 1000, height: 720 },
      });
      const releaseResponse = deferred<void>();
      try {
        page.setDefaultTimeout(20_000);
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        const oldResponse = deferred<unknown>();
        let holdNextSource = false;
        let failNextSource = false;
        await page.exposeFunction(
          "invoke",
          async (key: string, ...args: unknown[]) => {
            if (key === "languageServerJavaSource" && failNextSource) {
              failNextSource = false;
              return { kind: "failed" };
            }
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
            if (key === "languageServerJavaSource" && holdNextSource) {
              holdNextSource = false;
              oldResponse.resolve(result);
              await releaseResponse.promise;
            }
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
            let sourceReplies = 0;
            window.grove = {
              async invoke(key, ...args) {
                const response = await invoke(key, ...args);
                if (key === "languageServerJavaSource") {
                  sourceReplies++;
                  requestAnimationFrame(() => {
                    document.documentElement.dataset.javaSourceReplies =
                      String(sourceReplies);
                  });
                }
                return response;
              },
              on: () => () => {},
            };
          },
          { id: projects[0]!.session.id, path: file, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const title = ja ? "言語サーバー" : "Language server";
        const toolbar = page.getByRole("button", { name: title, exact: true });
        const panel = page.getByRole("region", { name: title, exact: true });
        const find = panel.getByRole("button", {
          name: ja ? "定義を検索" : "Find definition",
          exact: true,
        });
        const target = panel.getByRole("button", { name: candidate });
        const preview = page.getByRole("region", {
          name: ja ? "依存クラスの内容" : "Dependency class contents",
          exact: true,
        });
        const close = preview.getByRole("button", {
          name: ja ? "閉じる" : "Close",
        });
        const stop = panel.getByRole("button", {
          name: ja ? "言語サーバーを停止" : "Stop language server",
          exact: true,
        });
        for (const [index, { session, args }] of projects.entries()) {
          if (index > 0) {
            const confirmation = page.waitForEvent("dialog");
            const switching = page
              .getByRole("region", {
                name: ja ? "セッション一覧" : "Session list",
              })
              .getByRole("button", {
                name: new RegExp(`${markers[index]} ${locale}`),
              })
              .click();
            const leave = await confirmation;
            assert.equal(
              leave.message(),
              ja
                ? "未保存の変更があります。このファイルを離れますか？"
                : "Leave this file with unsaved changes?",
            );
            await leave.accept();
            await switching;
            const files = page.getByRole("region", {
              name: ja ? "ファイル一覧" : "Files",
              exact: true,
            });
            if (!(await files.isVisible()))
              await page
                .getByRole("button", {
                  name: ja ? "ファイル" : "Files",
                  exact: true,
                })
                .click();
            const caller = files.getByRole("button", {
              name: file,
              exact: true,
            });
            const sourceFolder = files.getByRole("button", {
              name: /^(フォルダー|Folder) src\/?$/,
            });
            await caller.or(sourceFolder).first().waitFor();
            if (await sourceFolder.isVisible()) await sourceFolder.click();
            await caller.click();
          }
          await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
          if (!(await panel.isVisible())) await toolbar.click();
          const configure = ja
            ? "言語サーバーを設定"
            : "Configure language server";
          await panel.getByRole("button", { name: configure }).click();
          const dialog = page.getByRole("dialog", { name: configure });
          await dialog
            .getByRole("textbox", {
              name: ja ? "実行ファイルの絶対パス" : "Executable absolute path",
            })
            .fill(executable);
          await dialog
            .getByRole("textbox", {
              name: ja
                ? "引数（JSON 文字列の配列）"
                : "Arguments (JSON array of strings)",
            })
            .fill(JSON.stringify(args));
          await dialog
            .getByRole("button", {
              name: ja ? "実行内容を確認" : "Review launch",
            })
            .click();
          await page
            .getByRole("dialog")
            .getByText(session.cwd, { exact: true })
            .waitFor();
          await page
            .getByRole("button", {
              name: ja ? "標準入出力で起動" : "Launch over stdio",
            })
            .click();
          await panel
            .getByText(ja ? "接続済み" : "Connected", { exact: true })
            .waitFor();
          const draft = `// unsaved ${markers[index]}`;
          await page.locator(".gc-file-host .view-line").first().click();
          await page.keyboard.press("Control+End");
          await page.keyboard.insertText(draft);
          await setCursorOnMethod(page);
          for (let attempt = 0; attempt < 10; attempt++) {
            await find.click();
            if (
              await target.waitFor({ timeout: 1_800 }).then(
                () => true,
                () => false,
              )
            )
              break;
          }
          await target.click();
          await preview
            .getByText("// " + markers[index], { exact: false })
            .waitFor();
          const highlight = preview.locator("mark");
          assert.match(await highlight.innerText(), /answer/);
          await assertVisibleInViewport(highlight);
          await assertVisibleInViewport(close);
          assert.equal(
            await preview.getByText("// " + markers[1 - index]).count(),
            0,
          );
          assert.equal(await readFile(join(session.cwd, file), "utf8"), source);
          if (index === 1) {
            releaseResponse.resolve();
            await page.waitForFunction(
              () => document.documentElement.dataset.javaSourceReplies === "4",
            );
            await preview
              .getByText("// " + markers[index], { exact: false })
              .waitFor();
            assert.equal(
              await preview.getByText("// " + markers[0]).count(),
              0,
            );
          }
          const screenshot = process.env.GROVE_JDTLS_SCREENSHOTS;
          if (screenshot && index === 0)
            await page.screenshot({ path: `${screenshot}-${locale}.png` });

          await close.click();
          assert.equal(
            await target.evaluate(
              (button) => button === document.activeElement,
            ),
            true,
          );
          await page
            .locator(".gc-file-host .view-line")
            .filter({ hasText: draft })
            .waitFor();
          if (index === 0) {
            await panel
              .getByRole("button", {
                name: ja ? "参照を検索" : "Find references",
                exact: true,
              })
              .click();
            await panel
              .getByRole("button", { name: /^src\/Caller\.java:4:\d+$/ })
              .waitFor();
            await find.click();
            await target.waitFor();
            failNextSource = true;
            await target.click();
            await preview.getByRole("alert").waitFor();
            await close.click();
            holdNextSource = true;
            await target.click();
            const delayed = await Promise.race([
              oldResponse.promise,
              once(AbortSignal.timeout(20_000), "abort").then(() => {
                throw Error("セッション A の依存クラスの応答を受信できません");
              }),
            ]);
            assert.ok(
              delayed && typeof delayed === "object" && "text" in delayed,
            );
            assert.match(String(delayed.text), /firstArtifact/);
          } else {
            assert.equal(await preview.count(), 0);
            await setCursorOnMethod(page, 5);
            await find.click();
            await panel
              .getByRole("button", {
                name: /library\.jar\/library\/CompiledOnly\.(java|class)/,
              })
              .click();
            const binary = preview.getByRole("region", {
              name: ja ? "Java の本文" : "Java source",
            });
            await binary.waitFor();
            assert.match(await binary.innerText(), /class CompiledOnly/);
            await close.click();
            await stop.click();
          }
        }
        const first = service.api.languageServerStatus(projects[0]!.session.id);
        if (first)
          await service.api.languageServerStop(
            projects[0]!.session.id,
            first.id,
          );
        assert.deepEqual(errors, []);
      } catch (error) {
        const screenshot = process.env.GROVE_JDTLS_SCREENSHOTS;
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-failure.png`,
          });
        throw error;
      } finally {
        releaseResponse.resolve();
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
