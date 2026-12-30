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
const kotlin = [
  "plugins { alias(libs.plugins.http.client.asProvider()) apply false }",
  "dependencies {",
  "  implementation(libs.http.urlParser)",
  "  implementation(libs.bundles.http.client.extra)",
  "}",
].join("\n");
const groovy = [
  "plugins { alias libs.plugins.http.client.extra apply false }",
  "def withHttp = libs.bundles.http.client.asProvider()",
  "dependencies {",
  "  implementation libs.http.client.get()",
  "  implementation withHttp",
  "}",
].join("\n");
const catalog = [
  "[versions]",
  'http-base = { strictly = "[1,2)", prefer = "1.3" }',
  "",
  "[libraries]",
  'http-Client = { module = "example:client", version.ref = "http_base" }',
  'http-URLParser = { module = "example:parser", version.ref = "http_base" }',
  "",
  "[plugins]",
  'http-Client = { id = "example.http", version.ref = "http-base" }',
  'http-Client-Extra = { id = "example.extra", version.ref = "http-base" }',
  "",
  "[bundles]",
  'http-Client = ["http-Client"]',
  'http-Client-Extra = ["http-Client", "http-URLParser"]',
  "",
].join("\n");
const journeys = [
  {
    locale: "ja",
    sourcePath: kotlinPath,
    source: kotlin,
    expression: "libs.http.urlParser",
    section: "libraries",
    label: "ライブラリ宣言を開く",
    key: "http-URLParser",
    line: 6,
    target: 'http-URLParser = { module = "example:parser"',
    stale: true,
  },
  {
    locale: "en",
    sourcePath: groovyPath,
    source: groovy,
    expression: "libs.http.client.get()",
    section: "libraries",
    label: "Open library declaration",
    key: "http-Client",
    line: 5,
    target: "http-base =",
    openVersion: true,
  },
  {
    locale: "ja",
    sourcePath: kotlinPath,
    source: kotlin,
    expression: "libs.plugins.http.client.asProvider()",
    section: "plugins",
    label: "プラグイン宣言を開く",
    key: "http-Client",
    line: 9,
    target: 'http-Client = { id = "example.http"',
  },
  {
    locale: "en",
    sourcePath: groovyPath,
    source: groovy,
    expression: "libs.plugins.http.client.extra",
    section: "plugins",
    label: "Open plugin declaration",
    key: "http-Client-Extra",
    line: 10,
    target: "http-base =",
    openVersion: true,
  },
  {
    locale: "ja",
    sourcePath: kotlinPath,
    source: kotlin,
    expression: "libs.bundles.http.client.extra",
    section: "bundles",
    label: "バンドル宣言を開く",
    key: "http-Client-Extra",
    line: 14,
    target: 'http-Client-Extra = ["http-Client", "http-URLParser"]',
  },
  {
    locale: "en",
    sourcePath: groovyPath,
    source: groovy,
    expression: "libs.bundles.http.client.asProvider()",
    section: "bundles",
    label: "Open bundle declaration",
    key: "http-Client",
    line: 13,
    target: 'http-Client = ["http-Client"]',
  },
];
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
  for (const journey of journeys) {
    const {
      locale,
      sourcePath,
      source,
      expression,
      section,
      label,
      key,
      line,
      target,
      stale,
      openVersion,
    } = journey;
    await writeFile(join(cwd, catalogPath), catalog);
    const page = await browser.newPage({
      viewport: { width: locale === "ja" ? 920 : 760, height: 800 },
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
    const usage = editor.locator(".view-line").filter({ hasText: expression });
    await usage.click();
    await page.keyboard.press("Home");
    const referenceLine = source
      .split("\n")
      .find((text) => text.includes(expression));
    assert.ok(referenceLine);
    for (let index = 0; index <= referenceLine.indexOf("libs."); index++)
      await page.keyboard.press("ArrowRight");
    const title =
      locale === "ja" ? "Gradle カタログを探す" : "Find in Gradle catalog";
    const search = page.getByRole("button", { name: title, exact: true });
    const panel = page.getByRole("region", { name: title });
    const alias = panel.getByRole("button", {
      name: `${label} ${key} ${catalogPath}:${line}:1`,
      exact: true,
    });
    const versionLabel =
      locale === "ja" ? "版キーの宣言を開く" : "Open version key declaration";
    const version = panel.getByRole("button", {
      name: `${versionLabel} http-base ${catalogPath}:2:1`,
      exact: true,
    });
    if (locale === "en") {
      await page.getByRole("button", { name: "Actions for this file" }).click();
      await page
        .getByRole("searchbox", { name: "Search file actions" })
        .fill("Gradle catalog");
    }
    await search.click();
    await alias.waitFor();
    if (section === "bundles") {
      assert.equal(
        await panel.getByRole("button", { name: versionLabel }).count(),
        0,
      );
    } else {
      await version.waitFor();
    }
    await alias.evaluate((button) =>
      button.scrollIntoView({ block: "nearest" }),
    );
    assert.equal(
      await alias.evaluate((button) => button === document.activeElement),
      true,
    );
    assert.equal(
      await panel.evaluate((region) => region.scrollWidth > region.clientWidth),
      false,
    );
    if (screenshots)
      await page.screenshot({
        path: `${screenshots}-${section}-${locale}.png`,
      });
    if (stale) {
      await writeFile(join(cwd, catalogPath), "\n" + catalog);
      await page.keyboard.press("Enter");
      await panel.getByRole("alert").waitFor();
      await usage.waitFor();
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
      await editor.locator(".monaco-editor.focused").waitFor();
      await writeFile(join(cwd, catalogPath), catalog);
      await search.click();
      await alias.waitFor();
    }
    if (openVersion) {
      await page.keyboard.press("Tab");
      assert.equal(
        await version.evaluate((button) => button === document.activeElement),
        true,
      );
    }
    await page.keyboard.press("Enter");
    const declaration = editor
      .locator(".view-line")
      .filter({ hasText: target });
    await declaration.waitFor();
    await editor.locator(".monaco-editor.focused").waitFor();
    await page.keyboard.insertText("#");
    await declaration.filter({ hasText: `#${target}` }).waitFor();
    await page.keyboard.press("Control+z");
    if (screenshots)
      await page.screenshot({
        path: `${screenshots}-${section}-${locale}-opened.png`,
      });
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser?.close();
  await service.shutdown();
  await rm(scratch, { recursive: true, force: true });
}
