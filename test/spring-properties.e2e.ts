import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { setTimeout as pause } from "node:timers/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Service } from "../src/service.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { deferred } from "./deferred.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = await mkdtemp(join(tmpdir(), "grove-spring-editor-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const path = "server/src/main/resources/application-dev.properties";
const metadataPath =
  "server/target/classes/META-INF/spring-configuration-metadata.json";
const original = "demo.mo : reliable\n";
const screenshots = process.env.GROVE_SPRING_SCREENSHOTS;
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();

try {
  const repository = join(scratch, "repo");
  const source = join(repository, path);
  await mkdir(dirname(source), { recursive: true });
  await writeFile(source, original);
  await writeFile(join(repository, "server/pom.xml"), "<project/>");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");

  const handlers = {
    ...service.api,
    choose: async () => undefined,
    flushDraftStorage: () => {},
    reloadRenderer: async () => {},
    setDialogLanguage: () => {},
    pluginCatalog: async () => "",
    terminal: async () => {},
    input: () => {},
    terminalDrained: () => {},
  };
  const errors: string[] = [];
  for (const locale of ["ja", "en"] as const) {
    const ja = locale === "ja";
    const session = await service.api.create(
      repository,
      ja ? "Spring Boot の設定" : "Spring Boot configuration",
    );
    const metadata = join(session.cwd, metadataPath);
    await mkdir(dirname(metadata), { recursive: true });
    const declarations = JSON.stringify({
      properties: [
        {
          name: "demo.mode",
          type: "java.lang.String",
          description: "Select the connection strategy for incoming requests.",
        },
        {
          name: "demo.mode-legacy",
          type: "java.lang.String",
          description: "Compatibility mode for older services.",
          deprecation: {
            level: "warning",
            since: "2.0",
            reason: "Use the shared connection strategy.",
            replacement: "demo.mode",
          },
        },
      ],
      hints: [
        {
          name: "demo.mode",
          values: [
            {
              value: "fast",
              description: "Select the first available connection.",
            },
            { value: "接続🌱", description: "Select the localized strategy." },
          ],
        },
      ],
    });
    await writeFile(metadata, declarations);
    const page = await browser.newPage({
      viewport: ja ? { width: 1380, height: 800 } : { width: 940, height: 680 },
    });
    page.setDefaultTimeout(7_000);
    page.on("pageerror", (error) => errors.push(error.message));
    let hold:
      | {
          arrived: ReturnType<typeof deferred<void>>;
          release: ReturnType<typeof deferred<void>>;
        }
      | undefined;
    await page.exposeFunction(
      "invoke",
      async (operation: string, ...args: unknown[]) => {
        const response: unknown = await dispatchDesktopRequest(
          handlers,
          operation,
          args,
        );
        if (operation === "readSpringConfiguration" && hold) {
          const pending = hold;
          hold = undefined;
          pending.arrived.resolve();
          await pending.release.promise;
        }
        return response;
      },
    );
    await page.addInitScript(
      ({ id, path, locale }) => {
        localStorage.setItem("grove.locale", locale);
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify(path));
        Reflect.set(window, "grove", {
          invoke: Reflect.get(window, "invoke"),
          on: () => () => {},
        });
      },
      { id: session.id, path, locale },
    );
    await page.goto(new URL("../dist/index.html", import.meta.url).href);

    const host = page.locator('.gc-file-host[aria-busy="false"]');
    const line = host.locator(".view-line").first();
    await line.click();
    await page.keyboard.press("Control+Home");
    for (let i = 0; i < "demo.mo".length; i++)
      await page.keyboard.press("ArrowRight");
    const command = page.getByRole("button", {
      name: ja ? "Spring Boot 設定候補" : "Spring Boot suggestions",
    });
    const dialog = page.getByRole("dialog", {
      name: ja ? "Spring Boot 設定候補" : "Spring Boot suggestions",
    });
    const mode = dialog.getByRole("button", { name: "demo.mode", exact: true });
    const filter = dialog.getByRole("textbox", {
      name: ja ? "候補を絞り込む" : "Filter suggestions",
    });
    if (ja) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.imeSetComposition", {
        text: "に",
        selectionStart: 1,
        selectionEnd: 1,
      });
      const composing = host.and(
        page.locator('[data-editor-composing="true"]'),
      );
      await composing.waitFor();
      await page.keyboard.press("Control+Space");
      assert.equal(await dialog.count(), 0);
      await cdp.send("Input.imeSetComposition", {
        text: "",
        selectionStart: 0,
        selectionEnd: 0,
      });
      await composing.waitFor({ state: "hidden" });
      await line.filter({ hasText: /demo\.mo\s*:\s*reliable/ }).waitFor();
      await cdp.detach();
      await page.keyboard.press("Control+Space");
    } else {
      await command.focus();
      await page.keyboard.press("Enter");
    }
    await dialog
      .getByText("Select the connection strategy for incoming requests.", {
        exact: true,
      })
      .waitFor();
    await dialog
      .getByText("java.lang.String", { exact: true })
      .first()
      .waitFor();
    await dialog
      .getByText("Use the shared connection strategy.", { exact: true })
      .waitFor();
    await dialog
      .getByRole("button", { name: ja ? "demo.mode を使う" : "Use demo.mode" })
      .waitFor();
    assert(await filter.evaluate((input) => input === document.activeElement));
    if (screenshots)
      await page.screenshot({ path: [screenshots, locale].join("-") + ".png" });
    await page.keyboard.press("Tab");
    assert(await mode.evaluate((button) => button === document.activeElement));
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "hidden" });
    await line.filter({ hasText: /demo\.mode\s*:\s*reliable/ }).waitFor();
    assert.equal(await readFile(join(session.cwd, path), "utf8"), original);
    await page.keyboard.press("Control+z");
    await line.filter({ hasText: /demo\.mo\s*:\s*reliable/ }).waitFor();
    await command.click();
    await mode.waitFor();

    await writeFile(
      metadata,
      JSON.stringify({ properties: [{ name: "demo.mode-v2" }] }),
    );
    await mode.click();
    await dialog
      .getByRole("status")
      .filter({
        hasText: ja
          ? "メタデータまたはエディターが変わりました"
          : "The metadata or editor changed",
      })
      .waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await line.filter({ hasText: /demo\.mo\s*:\s*reliable/ }).waitFor();
    await command.click();
    await dialog
      .getByRole("button", { name: "demo.mode-v2", exact: true })
      .waitFor();
    await page.keyboard.press("Escape");
    await writeFile(metadata, declarations);
    await command.click();
    await mode.click();
    await dialog.waitFor({ state: "hidden" });
    await page.keyboard.press("End");
    await command.click();
    assert.equal(
      await dialog.getByText("reliable", { exact: true }).count(),
      0,
    );
    await dialog.getByRole("button", { name: "接続🌱" }).click();
    await dialog.waitFor({ state: "hidden" });
    const saved = "demo.mode : \\u63a5\\u7d9a\\ud83c\\udf31\n";
    await line
      .filter({ hasText: /demo\.mode\s*:\s*\\u63a5\\u7d9a\\ud83c\\udf31/ })
      .waitFor();
    await page
      .getByRole("button", { name: ja ? "保存" : "Save", exact: true })
      .click();
    await page.getByText(ja ? "保存済み" : "Saved", { exact: true }).waitFor();
    assert.equal(await readFile(join(session.cwd, path), "utf8"), saved);
    assert.equal(await readFile(source, "utf8"), original);

    await line.click();
    await page.keyboard.press("Home");
    const delayed = { arrived: deferred<void>(), release: deferred<void>() };
    hold = delayed;
    try {
      await command.click();
      await Promise.race([
        delayed.arrived.promise,
        pause(7_000, undefined, { ref: false }).then(() =>
          assert.fail("候補の読み取りが始まりませんでした。"),
        ),
      ]);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await rm(metadata);
      await command.click();
      const missing = dialog.getByRole("status").filter({
        hasText: ja
          ? "このモジュールの Spring Boot 設定メタデータが見つかりません"
          : "No Spring Boot configuration metadata was found in this module",
      });
      await missing.waitFor();
      delayed.release.resolve();
      assert.equal(await mode.count(), 0);
      await missing.waitFor();
    } finally {
      delayed.release.resolve();
    }
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  await rm(scratch, { recursive: true, force: true });
}
