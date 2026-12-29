import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const compilerAvailable = jdkCompilerAvailable();
const compilerRequired = "PATH 上で JDK 17 以降を利用できません。";
const file = "Log.java";
const saved = [
  "class Log {",
  '  String example = "😀 legacyLog(example)";',
  "  void report() {",
  "    legacyLog(saved); // legacyLog(comment)",
  "    legacyLog(other);",
  "  }",
  "}",
  "",
].join("\r\n");

const HELD_SEARCH_TIMEOUT_MS = 12_000;
type HeldSearch = { id: string } | { error: unknown };

async function waitForHeldSearch(started: Promise<HeldSearch>) {
  const timer = new AbortController();
  try {
    const outcome = await Promise.race([
      started,
      delay(
        HELD_SEARCH_TIMEOUT_MS,
        {
          error: Error(
            "Java 構文検索の試験で、保留する応答を12秒以内に受け取れませんでした。",
          ),
        },
        { signal: timer.signal },
      ),
    ]);
    if ("error" in outcome) throw outcome.error;
    return outcome.id;
  } finally {
    timer.abort();
  }
}

test(
  "未保存の Java 式を探し、選んだ箇所への差分を適用して一度で元に戻す",
  {
    skip:
      !compilerAvailable && process.env.GITHUB_ACTIONS !== "true"
        ? compilerRequired
        : false,
    timeout: 95_000,
  },
  async () => {
    assert(compilerAvailable, compilerRequired);
    const previousWorktrees = process.env.ADE_WORKTREES;
    await using scratch = {
      path: await mkdtemp(join(tmpdir(), "grove-java-pattern-")),
      [Symbol.asyncDispose]() {
        if (previousWorktrees === undefined) delete process.env.ADE_WORKTREES;
        else process.env.ADE_WORKTREES = previousWorktrees;
        return rm(this.path, { recursive: true, force: true });
      },
    };
    process.env.ADE_WORKTREES = join(scratch.path, "trees");
    await using grove = {
      service: new Service(join(scratch.path, "profile.sqlite"), () => {}),
      async [Symbol.asyncDispose]() {
        try {
          await this.service.shutdown();
        } finally {
          this.service.store.db.close();
        }
      },
    };
    const { service } = grove;
    await using browser = await launchChromium();
    const repository = join(scratch.path, "repo");
    await mkdir(repository);
    await writeFile(join(repository, file), saved);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.api.create(repository, "構文検索を試す");
    const errors: string[] = [];
    for (const locale of ["ja", "en"] as const) {
      const page = await browser.newPage({
        viewport: { width: locale === "ja" ? 1180 : 790, height: 810 },
      });
      const label = (ja: string, en: string) => (locale === "ja" ? ja : en);
      page.setDefaultTimeout(8_000);
      page.on("pageerror", (error) => errors.push(error.message));
      const staleStarted = deferred<HeldSearch>();
      const staleRelease = deferred<void>();
      const cancelled: unknown[] = [];
      let holdSearch = false;
      await page.exposeFunction(
        "invoke",
        async (operation: string, ...args: unknown[]) => {
          if (operation === "cancelJavaCodePattern") cancelled.push(args[0]);
          const held = operation === "javaCodePattern" && holdSearch;
          if (held) holdSearch = false;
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
            if (held) {
              assert(typeof args[0] === "string");
              staleStarted.resolve({ id: args[0] });
              await staleRelease.promise;
            }
            return reply;
          } catch (error) {
            if (held) staleStarted.resolve({ error });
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
          window.grove = { invoke: window.invoke, on: () => () => {} };
        },
        { sessionId: session.id, file, locale },
      );
      await page.goto(new URL("../dist/index.html", import.meta.url).href);
      const lines = page.locator('.gc-file-host[aria-busy="false"] .view-line');
      const firstCall = lines.filter({ hasText: "legacyLog(saved);" });
      await firstCall.click();
      await page.keyboard.press("Home");
      await page.keyboard.press("Home");
      await page.keyboard.press("Shift+End");
      await page.keyboard.insertText(
        "    legacyLog(draft); // legacyLog(comment)",
      );
      await lines.filter({ hasText: "legacyLog(draft);" }).waitFor();
      await page.keyboard.press("Home");

      const searchLabel = label("構文検索", "Code pattern search");
      await page
        .getByRole("button", { name: searchLabel, exact: true })
        .click();
      const search = page.getByRole("region", { name: searchLabel });
      await search
        .getByRole("textbox", { name: label("検索式", "Search expression") })
        .fill("legacyLog($value$)");
      await search
        .getByRole("button", { name: label("検索", "Search"), exact: true })
        .click();
      const draft = search.getByRole("checkbox", {
        name: /legacyLog\(draft\)/,
      });
      await draft.waitFor();
      assert.equal(await search.getByRole("checkbox").count(), 2);
      await draft.check();
      await search
        .getByRole("textbox", {
          name: label("置換式", "Replacement expression"),
        })
        .fill("logger.info($value$)");
      const screenshots = process.env.GROVE_JAVA_PATTERN_SCREENSHOTS;
      if (screenshots)
        await page.screenshot({
          path: join(screenshots, `search-${locale}.png`),
        });
      await search
        .getByRole("button", { name: label("差分を確認", "Review changes") })
        .click();
      const preview = page.getByRole("dialog", {
        name: label("置換の差分", "Replacement preview"),
      });
      await preview
        .locator(".view-line")
        .filter({ hasText: "logger.info(draft);" })
        .waitFor();
      const apply = preview
        .getByRole("button", { name: label("適用", "Apply"), exact: true })
        .and(page.locator("button:enabled"));
      await apply.waitFor();
      if (screenshots)
        await page.screenshot({
          path: join(screenshots, `preview-${locale}.png`),
        });
      await apply.click();
      await lines.filter({ hasText: "logger.info(draft);" }).waitFor();
      await lines.filter({ hasText: "legacyLog(other);" }).waitFor();
      assert.equal(await service.api.read(session.id, file), saved);
      await page.keyboard.press("ControlOrMeta+z");
      await lines.filter({ hasText: "legacyLog(draft);" }).waitFor();
      assert.equal(
        await lines.filter({ hasText: "logger.info(draft);" }).count(),
        0,
      );
      if (locale === "en") {
        const expression = search.getByRole("textbox", {
          name: "Search expression",
        });
        const run = search.getByRole("button", {
          name: "Search",
          exact: true,
        });
        const draftLine = lines.filter({ hasText: "legacyLog(draft);" });
        holdSearch = true;
        try {
          await expression.fill("legacyLog($value$)");
          await run.click();
          const requestId = await waitForHeldSearch(staleStarted.promise);
          await draftLine.click();
          await page.keyboard.press("Home");
          await page.keyboard.press("Home");
          await page.keyboard.press("Shift+End");
          await page.keyboard.insertText("    legacyLog(updated);");
          await search.getByText("The file changed. Search again.").waitFor();
          staleRelease.resolve();
          await run.click();
          const updated = search.getByRole("checkbox", {
            name: /legacyLog\(updated\)/,
          });
          await updated.waitFor();
          assert.equal(await draft.count(), 0);
          assert.deepEqual(cancelled, [requestId]);
          await updated.check();
          await search.getByRole("button", { name: "Review changes" }).click();
          await preview
            .getByRole("button", { name: "Apply", exact: true })
            .click();
          await lines.filter({ hasText: "logger.info(updated);" }).waitFor();

          const external = saved.replace(
            "legacyLog(saved)",
            "legacyLog(external)",
          );
          await writeFile(join(session.cwd, file), external);
          await page.getByRole("button", { name: "Save", exact: true }).click();
          await page
            .getByRole("alert")
            .filter({ hasText: /changed|外部で変更/ })
            .waitFor();
          await lines.filter({ hasText: "logger.info(updated);" }).waitFor();
          assert.equal(await service.api.read(session.id, file), external);
        } finally {
          staleRelease.resolve();
        }
      }
      await page.close();
    }
    assert.deepEqual(errors, []);
  },
);
