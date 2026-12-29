import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const file = "Pattern.kt";
const saved = [
  "// pair(saved, saved)",
  'val description = "🌱 pair(saved, saved)"',
  "val different = pair(saved, other)",
  "val current = pair(saved, saved)",
  "",
].join("\r\n");

function waitForIpc<T>(reply: Promise<T>) {
  const controller = new AbortController();
  return Promise.race([
    reply,
    pause(12_000, undefined, { signal: controller.signal, ref: false }).then(
      () => assert.fail("Kotlin の構文検索の IPC 応答を受け取れませんでした。"),
    ),
  ]).finally(() => controller.abort());
}

test(
  "未保存の Kotlin 式を日英の画面から検索し、選んだ範囲へ移動する",
  {
    skip:
      process.env.GROVE_TEST_KOTLINC !== "1"
        ? "GROVE_TEST_KOTLINC=1 と Kotlin/JVM の配布物が必要です。"
        : false,
    timeout: 100_000,
  },
  async () => {
    const scratch = await mkdtemp(
      join(tmpdir(), "grove-kotlin-pattern-browser-"),
    );
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "profile.sqlite"), () => {});
    try {
      const repository = join(scratch, "repo");
      await mkdir(repository);
      await writeFile(join(repository, file), saved);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", "-f", "--", file);
      git(...testGitIdentity, "commit", "-qm", "Initial");
      const browser = await launchChromium();
      try {
        const errors: string[] = [];
        for (const locale of ["ja", "en"] as const) {
          const session = await service.api.create(
            repository,
            "Kotlin の式を検索",
          );
          const page = await browser.newPage({
            viewport: { width: locale === "ja" ? 1160 : 820, height: 790 },
          });
          const label = (ja: string, en: string) => (locale === "ja" ? ja : en);
          page.setDefaultTimeout(12_000);
          page.on("pageerror", (error) => errors.push(error.message));
          const started = deferred<{ id: unknown } | { error: unknown }>();
          const release = deferred<void>();
          const returned = deferred<void>();
          const stopped = deferred<unknown>();
          let holdReply = false;
          let heldRequestId: unknown;
          await page.exposeFunction("kotlinPatternSettled", (id: unknown) => {
            if (heldRequestId !== undefined && id === heldRequestId)
              returned.resolve();
          });
          await page.exposeFunction(
            "invoke",
            async (operation: string, ...args: unknown[]) => {
              if (operation === "cancelKotlinCodePattern")
                stopped.resolve(args[0]);
              const hold = operation === "searchKotlinCodePattern" && holdReply;
              try {
                const reply = await dispatchDesktopRequest(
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
                  operation,
                  args,
                );
                if (hold) {
                  assert(
                    reply &&
                      typeof reply === "object" &&
                      "kind" in reply &&
                      reply.kind === "matches",
                  );
                  heldRequestId = args[1];
                  started.resolve({ id: heldRequestId });
                  await release.promise;
                }
                return reply;
              } catch (error) {
                if (hold) started.resolve({ error });
                throw error;
              }
            },
          );
          await page.addInitScript(
            ({ sessionId, file, locale }) => {
              localStorage.setItem("grove.locale", locale);
              localStorage.setItem("current", JSON.stringify(sessionId));
              localStorage.setItem("editing", "true");
              localStorage.setItem("selected", JSON.stringify(file));
              window.grove = {
                invoke: async (operation, ...args) => {
                  const reply = await window.invoke(operation, ...args);
                  if (operation === "searchKotlinCodePattern") {
                    const notify = Reflect.get(window, "kotlinPatternSettled");
                    // The DOM assertion runs after the search reply reaches the renderer.
                    requestAnimationFrame(() =>
                      requestAnimationFrame(() => {
                        Reflect.apply(notify, window, [args[1]]);
                      }),
                    );
                  }
                  return reply;
                },
                on: () => () => {},
              };
            },
            { sessionId: session.id, file, locale },
          );
          try {
            await page.goto(
              new URL("../dist/index.html", import.meta.url).href,
            );
            const host = page.locator('.gc-file-host[aria-busy="false"]');
            const lines = host.locator(".view-line");
            await lines
              .filter({ hasText: "val current = pair(saved, saved)" })
              .click();
            await page.keyboard.press("Home");
            await page.keyboard.press("Shift+End");
            await page.keyboard.insertText(
              "val current = pair(draft, /* note */ draft)",
            );
            await lines
              .filter({ hasText: "pair(draft, /* note */ draft)" })
              .waitFor();
            await page.keyboard.press("Home");

            const searchLabel = label("構文検索", "Code pattern search");
            await page
              .getByRole("button", {
                name: label("このファイルの操作", "Actions for this file"),
                exact: true,
              })
              .click();
            const actionSearch = page.getByRole("searchbox", {
              name: label("ファイルの操作を検索", "Search file actions"),
            });
            await actionSearch.fill(
              label("Code pattern search Kotlin", "Kotlin 構文検索"),
            );
            const opener = page.getByRole("button", {
              name: searchLabel,
              exact: true,
            });
            await opener.press("Enter");
            const panel = page.getByRole("region", { name: searchLabel });
            const expression = panel.getByRole("textbox", {
              name: label("検索式", "Search expression"),
            });
            const search = panel.getByRole("button", {
              name: label("検索", "Search"),
              exact: true,
            });
            await expression.fill("pair($value$, $value$)");
            await search.click();
            const matches = panel.getByRole("list", {
              name: label("構文検索の結果", "Code pattern matches"),
            });
            const match = matches.getByRole("button", {
              name: /pair\(draft, \/\* note \*\/ draft\)/,
            });
            await match.waitFor();
            assert.equal(await matches.getByRole("button").count(), 1);
            const screenshots = process.env.GROVE_KOTLIN_PATTERN_SCREENSHOTS;
            if (screenshots)
              await page.screenshot({
                path: join(screenshots, `kotlin-pattern-${locale}.png`),
              });
            await match.click();
            await page.keyboard.insertText("changed");
            const changedLine = lines.filter({
              hasText: /^val\s+current\s+=\s+changed$/,
            });
            await changedLine.waitFor().catch(async (error: unknown) => {
              throw Error(JSON.stringify(await lines.allTextContents()), {
                cause: error,
              });
            });
            await panel
              .getByText(
                label(
                  "本文が変わりました。もう一度検索してください。",
                  "The file changed. Search again.",
                ),
              )
              .waitFor();
            assert.equal(await match.count(), 0);
            assert.equal(
              await readFile(join(session.cwd, file), "utf8"),
              saved,
            );
            assert.equal(await readFile(join(repository, file), "utf8"), saved);

            if (locale === "en") {
              holdReply = true;
              await expression.fill("changed");
              await search.click();
              const request = await waitForIpc(started.promise);
              if ("error" in request) throw request.error;
              await changedLine.click();
              await page.keyboard.press("End");
              await page.keyboard.insertText("Again");
              assert.equal(await waitForIpc(stopped.promise), request.id);
              release.resolve();
              await waitForIpc(returned.promise);
              await panel
                .getByText("The file changed. Search again.")
                .waitFor();
              assert.equal(await matches.count(), 0);
            }
            await actionSearch.fill("Language server");
            await opener.waitFor({ state: "hidden" });
            await expression.focus();
            await expression.press("Escape");
            await panel.waitFor({ state: "detached" });
            assert(
              await host.evaluate((element) =>
                element.contains(document.activeElement),
              ),
            );
          } finally {
            release.resolve();
            await page.close();
          }
        }
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
    } finally {
      await service.shutdown();
      service.store.db.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
