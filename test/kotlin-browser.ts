import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import type { Locator } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

async function waitForEditorLine(host: Locator, text: RegExp) {
  const lines = host.locator(".view-line");
  try {
    await lines.filter({ hasText: text }).waitFor({ timeout: 8_000 });
  } catch (error) {
    throw Error(
      `エディターの表示が期待と異なります。 ${JSON.stringify(await lines.allTextContents())}`,
      { cause: error },
    );
  }
}

async function waitForCompiler(ready: Promise<void>) {
  await Promise.race([
    ready,
    pause(35_000, undefined, { ref: false }).then(() => {
      assert.fail("Kotlin の検査結果が届きませんでした。");
    }),
  ]);
}

execFileSync("kotlinc", ["-version"], { stdio: "inherit", timeout: 10_000 });
const scratch = await mkdtemp(join(tmpdir(), "grove-kotlin-browser-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();
try {
  const path = "Demo.kt";
  const saved = "fun answer(): Int = 42\r\n";
  const draft = '\tfun draft(): Int { return "wrong" }';
  const repository = join(scratch, "repo");
  execFileSync("git", ["init", "-q", repository]);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  await writeFile(join(repository, path), saved);
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const first = await service.api.create(repository, "Kotlin 一件目");
  const second = await service.api.create(repository, "Kotlin 二件目");
  const entrypoint = new URL("../dist/index.html", import.meta.url).href;
  const screenshots = process.env.GROVE_KOTLIN_SCREENSHOTS;
  const errors: string[] = [];

  for (const locale of ["ja", "en"] as const) {
    const ja = locale === "ja";
    const page = await browser.newPage({
      viewport: ja
        ? { width: 1400, height: 780 }
        : { width: 1020, height: 660 },
    });
    page.setDefaultTimeout(45_000);
    page.on("pageerror", (error) => errors.push(error.message));
    let held:
      | {
          ready: ReturnType<typeof deferred<void>>;
          release: ReturnType<typeof deferred<void>>;
        }
      | undefined;
    await page.exposeFunction(
      "invoke",
      async (operation: string, ...args: unknown[]) => {
        if (operation === "setDialogLanguage") return;
        assert(Object.hasOwn(service.api, operation), operation);
        const handler: unknown = Reflect.get(service.api, operation);
        assert(typeof handler === "function", operation);
        const response: unknown = await Reflect.apply(
          handler,
          service.api,
          args,
        );
        const pending = held;
        if (operation === "checkKotlin" && pending) {
          pending.ready.resolve();
          await pending.release.promise;
        }
        return response;
      },
    );
    await page.addInitScript(
      ({ id, file, language }) => {
        localStorage.setItem("grove.locale", language);
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify(file));
        Reflect.set(window, "grove", {
          invoke: Reflect.get(window, "invoke"),
          on: () => () => {},
        });
      },
      { id: first.id, file: path, language: locale },
    );
    await page.goto(entrypoint);
    const host = page.locator('.gc-file-host[aria-busy="false"]');
    await host.waitFor();
    await host.locator(".view-line").first().click();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText(draft);

    const action = page.getByRole("button", {
      name: ja ? "Kotlin で検査" : "Check with Kotlin",
      exact: true,
    });
    const problems = page.getByRole("region", {
      name: ja ? "問題" : "Problems",
    });
    await action.focus();
    await page.keyboard.press("Enter");
    const issue = problems.getByRole("button", { name: /mismatch/i });
    await issue.waitFor();
    await issue
      .getByText(`2:${draft.indexOf('"wrong"') + 1}`, { exact: true })
      .waitFor();
    assert.equal(await readFile(join(first.cwd, path), "utf8"), saved);
    await issue.focus();
    await page.keyboard.press("Enter");
    await host.locator(":focus").first().waitFor({ state: "attached" });
    if (screenshots)
      await page.screenshot({ path: `${screenshots}-${locale}.png` });
    await page.keyboard.insertText("0");
    await waitForEditorLine(host, /return\s+0"wrong"/);
    await issue.waitFor({ state: "hidden" });

    if (ja) {
      await page.keyboard.press("Backspace");
      await waitForEditorLine(host, /return\s+"wrong"/);
      held = { ready: deferred(), release: deferred() };
      await action.click();
      await waitForCompiler(held.ready.promise);
      await host.locator(".view-line").last().click();
      await page.keyboard.press("Control+End");
      await page.keyboard.insertText("\n// 検査後の編集中の内容");
      await problems
        .getByText("検査中に内容が変わりました。もう一度検査してください。")
        .waitFor();
      held.release.resolve();
      held = undefined;
      await issue.waitFor({ state: "hidden" });

      held = { ready: deferred(), release: deferred() };
      await action.click();
      await waitForCompiler(held.ready.promise);
      page.once("dialog", (dialog) => dialog.accept());
      await page.getByRole("button", { name: /^Kotlin 二件目/ }).click();
      await problems.waitFor({ state: "hidden" });
      held.release.resolve();
      held = undefined;
      await page.getByRole("button", { name: "ファイル", exact: true }).click();
      await page.getByTitle(path, { exact: true }).click();
      await host.waitFor();
      await action.click();
      await problems
        .getByText("Kotlin の指摘はありません。", { exact: true })
        .waitFor();
      await issue.waitFor({ state: "hidden" });
      assert.equal(await readFile(join(second.cwd, path), "utf8"), saved);
    }
    const actions = page.getByRole("button", {
      name: ja ? "このファイルの操作" : "Actions for this file",
      exact: true,
    });
    await actions.click();
    const query = page.getByRole("searchbox", {
      name: ja ? "ファイルの操作を検索" : "Search file actions",
    });
    const check = ja ? "Check with Kotlin" : "Kotlin で検査";
    await query.fill(check);
    const stop = page.getByRole("button", {
      name: ja ? "Kotlin 検査を中止" : "Stop Kotlin check",
      exact: true,
    });
    const startButton = await action.elementHandle();
    held = { ready: deferred(), release: deferred() };
    await action.press("Enter");
    await waitForCompiler(held.ready.promise);
    await stop.waitFor();
    assert(
      await stop.evaluate(
        (button, original) =>
          button === original && document.activeElement === button,
        startButton,
      ),
    );
    if (screenshots)
      await page.screenshot({
        path: `${screenshots}-${locale}-cancel-action.png`,
      });
    await page.keyboard.press("Enter");
    await problems
      .getByText(
        ja ? "Kotlin の検査を中止しました。" : "The Kotlin check was stopped.",
        { exact: true },
      )
      .waitFor();
    assert.equal(await query.inputValue(), check);
    assert(
      await action.evaluate((button) => document.activeElement === button),
    );
    held.release.resolve();
    held = undefined;
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  await rm(scratch, { recursive: true, force: true });
}
