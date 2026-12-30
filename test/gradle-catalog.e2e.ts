import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Browser } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = await mkdtemp(join(tmpdir(), "grove-gradle-catalog-browser-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repository = join(scratch, "repo");
const kotlinPath = "app/build.gradle.kts";
const groovyPath = "backend/build.gradle";
const catalogPath = "gradle/libs.versions.toml";
const kotlin = "dependencies {\nimplementation(libs.http.urlParser)\n}\n";
const groovy = "dependencies {\nimplementation libs.http.client.get()\n}\n";
const catalog = [
  "[versions]",
  'http-base = { strictly = "[1,2)", prefer = "1.3" }',
  "",
  "[libraries]",
  'http-Client = { module = "example:client", version.ref = "http_base" }',
  'http-URLParser = { module = "example:parser", version.ref = "http_base" }',
  "",
].join("\n");
const service = new Service(join(scratch, "profile.sqlite"), () => {});
let browser: Browser | undefined;
try {
  for (const [path, content] of [
    ["settings.gradle.kts", 'include("app", "backend")\n'],
    [kotlinPath, kotlin],
    [groovyPath, groovy],
    [catalogPath, catalog],
  ]) {
    await mkdir(dirname(join(repository, path)), { recursive: true });
    await writeFile(join(repository, path), content);
  }
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository, stdio: "ignore" });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repository, "Gradle の依存を読む");
  const cwd = service.store.get(session.id).cwd;
  browser = await launchChromium();
  const screenshots = process.env.GROVE_GRADLE_CATALOG_SCREENSHOTS;
  for (const [locale, sourcePath, source] of [
    ["ja", kotlinPath, kotlin],
    ["en", groovyPath, groovy],
  ]) {
    await writeFile(join(cwd, catalogPath), catalog);
    const page = await browser.newPage({
      viewport: { width: 920, height: 800 },
    });
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.exposeFunction("invoke", (method: string, ...args: unknown[]) =>
      dispatchDesktopRequest(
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
        method,
        args,
      ),
    );
    await page.addInitScript(
      ({ id, sourcePath, locale }) => {
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify(sourcePath));
        localStorage.setItem("grove.locale", locale);
        window.grove = { invoke: window.invoke, on: () => () => {} };
      },
      { id: session.id, sourcePath, locale },
    );
    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    const editor = page.locator('.gc-file-host[aria-busy="false"]');
    const usage = editor
      .locator(".view-line")
      .filter({ hasText: "libs.http." });
    await usage.click();
    await page.keyboard.press("Home");
    const referenceLine = source
      .split("\n")
      .find((line) => line.includes("libs."));
    assert.ok(referenceLine);
    for (let index = 0; index <= referenceLine.indexOf("libs."); index++)
      await page.keyboard.press("ArrowRight");
    const title =
      locale === "ja" ? "Gradle カタログを探す" : "Find in Gradle catalog";
    const search = page.getByRole("button", { name: title, exact: true });
    const panel = page.getByRole("region", { name: title });
    const library = panel.getByRole("button", {
      name:
        locale === "ja"
          ? /http-URLParser .*libs\.versions\.toml:6:1/
          : /http-Client .*libs\.versions\.toml:5:1/,
    });
    const version = panel.getByRole("button", {
      name: /http-base .*libs\.versions\.toml:2:1/,
    });
    await search.click();
    await library.waitFor();
    await version.waitFor();
    await library.evaluate((button) =>
      button.scrollIntoView({ block: "nearest" }),
    );
    assert.equal(
      await library.evaluate((button) => button === document.activeElement),
      true,
    );
    assert.equal(
      await panel.evaluate((region) => region.scrollWidth > region.clientWidth),
      false,
    );
    if (screenshots)
      await page.screenshot({ path: `${screenshots}-${locale}.png` });
    if (locale === "ja") {
      await writeFile(join(cwd, catalogPath), "\n" + catalog);
      await page.keyboard.press("Enter");
      await panel.getByRole("alert").waitFor();
      await usage.waitFor();
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
      await editor.locator(".monaco-editor.focused").waitFor();
      await writeFile(join(cwd, catalogPath), catalog);
      await search.click();
      await library.waitFor();
      await page.keyboard.press("Enter");
    } else {
      await page.keyboard.press("Tab");
      assert.equal(
        await version.evaluate((button) => button === document.activeElement),
        true,
      );
      await page.keyboard.press("Enter");
    }
    const declaration = editor.locator(".view-line").filter({
      hasText: locale === "ja" ? "http-URLParser =" : "http-base =",
    });
    await declaration.waitFor();
    await editor.locator(".monaco-editor.focused").waitFor();
    await page.keyboard.insertText("#");
    await declaration
      .filter({
        hasText: locale === "ja" ? "#http-URLParser =" : "#http-base =",
      })
      .waitFor();
    await page.keyboard.press("Control+z");
    if (screenshots)
      await page.screenshot({ path: `${screenshots}-${locale}-opened.png` });
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser?.close();
  await service.shutdown();
  await rm(scratch, { recursive: true, force: true });
}
