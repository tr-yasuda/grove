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

const scratch = await mkdtemp(join(tmpdir(), "grove-maven-pom-browser-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repository = join(scratch, "repo");
const sourcePath = "app/pom.xml";
const parentPath = "base/pom.xml";
const intermediatePath = "middle/pom.xml";
const parent = [
  '<?xml version="1.0"?>',
  '<project xmlns="http://maven.apache.org/POM/4.0.0">',
  "  <modelVersion>4.0.0</modelVersion>",
  "  <groupId>com.example</groupId>",
  "  <artifactId>base</artifactId>",
  "  <version>1.0</version>",
  "  <packaging>pom</packaging>",
  "  <properties><service.name>base</service.name></properties>",
  "  <profiles>",
  "    <profile>",
  "      <id>development</id>",
  "      <properties>",
  "        <service.name>dev</service.name>",
  "      </properties>",
  "    </profile>",
  "  </profiles>",
  "</project>",
].join("\n");
const intermediate = [
  '<project xmlns="http://maven.apache.org/POM/4.0.0">',
  "  <modelVersion>4.0.0</modelVersion>",
  "  <parent>",
  "    <groupId>com.example</groupId>",
  "    <artifactId>base</artifactId>",
  "    <version>1.0</version>",
  "    <relativePath>../base</relativePath>",
  "  </parent>",
  "  <artifactId>middle</artifactId>",
  "  <packaging>pom</packaging>",
  "</project>",
].join("\n");
const source = [
  '<project xmlns="http://maven.apache.org/POM/4.0.0">',
  "  <modelVersion>4.0.0</modelVersion>",
  "  <parent>",
  "    <groupId>com.example</groupId>",
  "    <artifactId>middle</artifactId>",
  "    <version>1.0</version>",
  "    <relativePath>../middle</relativePath>",
  "  </parent>",
  "  <artifactId>service</artifactId>",
  "  <name>${service.name}</name>",
  "</project>",
].join("\n");

const service = new Service(join(scratch, "profile.sqlite"), () => {});
let browser: Browser | undefined;
try {
  for (const [path, content] of [
    [sourcePath, source],
    [parentPath, parent],
    [intermediatePath, intermediate],
  ]) {
    await mkdir(dirname(join(repository, path)), { recursive: true });
    await writeFile(join(repository, path), content);
  }
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository, stdio: "ignore" });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repository, "Maven の宣言を読む");
  const cwd = service.store.get(session.id).cwd;
  browser = await launchChromium();
  const screenshots = process.env.GROVE_MAVEN_POM_SCREENSHOTS;
  for (const locale of ["ja", "en"]) {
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
    const usageLine =
      locale === "ja" ? "<parent>" : "<name>${service.name}</name>";
    const usage = editor.locator(".view-line").filter({ hasText: usageLine });
    await usage.click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Home");
    for (let column = 0; column < (locale === "ja" ? 4 : 12); column++)
      await page.keyboard.press("ArrowRight");
    const title =
      locale === "ja" ? "Maven の宣言を探す" : "Find Maven declaration";
    const search = page.getByRole("button", { name: title, exact: true });
    const panel = page.getByRole("region", { name: title });
    const first = panel.getByRole("button", {
      name:
        locale === "ja"
          ? /親 POM を開く com.example:middle:1.0 middle\/pom.xml:1:1/
          : /Open property declaration service.name base\/pom.xml:8:15/,
    });
    const profile = panel.getByRole("button", {
      name: /Open declaration in profile development service.name base\/pom.xml:13:9/,
    });
    await search.click();
    await first.waitFor();
    assert.equal(
      await first.evaluate((button) => button === document.activeElement),
      true,
    );
    assert.equal(
      await panel.evaluate((region) => region.scrollWidth > region.clientWidth),
      false,
    );
    if (locale === "en") await profile.waitFor();
    if (screenshots)
      await page.screenshot({ path: screenshots + "-" + locale + ".png" });
    if (locale === "en") {
      await page.keyboard.press("Tab");
      assert.equal(
        await profile.evaluate((button) => button === document.activeElement),
        true,
      );
      await writeFile(join(cwd, intermediatePath), "\n" + intermediate);
      await page.keyboard.press("Enter");
      await panel.getByRole("alert").waitFor();
      await usage.waitFor();
      if (screenshots)
        await page.screenshot({ path: screenshots + "-en-changed.png" });
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
      await editor.locator(".monaco-editor.focused").waitFor();
      await writeFile(join(cwd, intermediatePath), intermediate);
      await search.click();
      await first.waitFor();
      await page.keyboard.press("Tab");
    }
    await page.keyboard.press("Enter");
    const text =
      locale === "ja"
        ? '<project xmlns="http://maven.apache.org/POM/4.0.0">'
        : "<service.name>dev</service.name>";
    const declaration = editor.locator(".view-line").filter({ hasText: text });
    await panel.waitFor({ state: "hidden" });
    await declaration.waitFor();
    await editor.locator(".monaco-editor.focused").waitFor();
    await page.keyboard.insertText("#");
    await declaration.filter({ hasText: "#" + text }).waitFor();
    assert.equal(await search.isDisabled(), true);
    await page.keyboard.press("Control+z");
    if (screenshots)
      await page.screenshot({
        path: screenshots + "-" + locale + "-opened.png",
      });
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser?.close();
  await service.shutdown();
  await rm(scratch, { recursive: true, force: true });
}
