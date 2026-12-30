import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { Browser, Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const descriptor = "orders/src/main/webapp/WEB-INF/web.xml";
const javaPath = "orders/src/main/java/example/Orders.java";
const javaSource = "package example;\n\npublic class Orders {}\n";
const webXml = `<web-app xmlns="https://jakarta.ee/xml/ns/jakartaee" version="6.0">
  <servlet>
    <servlet-name>orders</servlet-name>
    <servlet-class>example.Orders</servlet-class>
  </servlet>
  <servlet>
    <servlet-name>page</servlet-name>
    <jsp-file>/welcome.jsp</jsp-file>
  </servlet>
  <servlet-mapping>
    <servlet-name>orders</servlet-name>
    <url-pattern>/orders/*</url-pattern>
  </servlet-mapping>
  <servlet-mapping>
    <servlet-name>page</servlet-name>
    <url-pattern/>
    <url-pattern>*.view</url-pattern>
  </servlet-mapping>
  <servlet-mapping>
    <servlet-name>external</servlet-name>
    <url-pattern>/</url-pattern>
    <url-pattern>broken&#10;line</url-pattern>
  </servlet-mapping>
</web-app>
`;

test("Chromium で Servlet マッピングを検索し、XML の元の行に移動する", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-servlet-browser-"));
  const repository = join(scratch, "repo");
  const previousWorktrees = process.env.ADE_WORKTREES;
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  let browser: Browser | undefined;
  try {
    for (const [path, content] of [
      [descriptor, webXml],
      [javaPath, javaSource],
      ["catalog/src/main/java/example/Orders.java", javaSource],
    ]) {
      const filename = join(repository, path);
      await mkdir(dirname(filename), { recursive: true });
      await writeFile(filename, content);
    }
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.create(repository, "注文");
    const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
      ...service.api,
      choose: async () => undefined,
      terminal: async () => {},
      input: () => {},
      terminalDrained: () => {},
      flushDraftStorage: () => {},
      reloadRenderer: async () => {},
      setDialogLanguage: () => {},
      pluginCatalog: async () => "",
    };

    browser = await launchChromium();
    const errors: string[] = [];
    async function openWebXml(page: Page, locale: "ja" | "en") {
      page.on("pageerror", (error) => errors.push(error.message));
      await page.exposeFunction(
        "invoke",
        (operation: string, ...args: unknown[]) =>
          dispatchDesktopRequest(handlers, operation, args),
      );
      await page.addInitScript(
        ({ id, path, locale }) => {
          localStorage.setItem("current", JSON.stringify(id));
          localStorage.setItem("selected", JSON.stringify(path));
          localStorage.setItem("editing", "true");
          localStorage.setItem("grove.locale", locale);
          Reflect.set(window, "grove", {
            invoke: Reflect.get(window, "invoke"),
            on: () => () => {},
          });
        },
        { id: session.id, path: descriptor, locale },
      );
      await page.goto(new URL("../dist/index.html", import.meta.url).href);
      const editor = page.locator('.gc-file-host[aria-busy="false"]');
      await editor
        .locator(".view-line")
        .filter({ hasText: "/orders/*" })
        .waitFor();
      const title = locale === "ja" ? "Servlet マッピング" : "Servlet mappings";
      return {
        editor,
        opener: page.getByRole("button", { name: title, exact: true }),
        panel: page.getByRole("region", { name: title }),
      };
    }

    const screenshots = process.env.GROVE_SERVLET_SCREENSHOTS;
    const ja = await browser.newPage({
      viewport: { width: 1360, height: 820 },
    });
    const jaView = await openWebXml(ja, "ja");
    assert.equal(await jaView.opener.count(), 1, "web.xml の操作が表示される");
    await jaView.opener.focus();
    await ja.keyboard.press("Enter");
    const filter = jaView.panel.getByRole("searchbox", {
      name: "マッピングを検索",
    });
    const pattern = jaView.panel.getByRole("button", { name: /\/orders\/\*/ });
    await pattern.waitFor();
    if (screenshots) {
      if (jdkCompilerAvailable())
        await jaView.panel
          .getByRole("button", { name: /Java ソース候補/ })
          .waitFor();
      await ja.screenshot({ path: `${screenshots}-ja.png` });
    }
    await filter.fill("example.Orders");
    assert.equal(
      await jaView.panel.getByRole("button", { name: /\*\.view/ }).count(),
      0,
    );
    await pattern.click();
    await jaView.editor.locator(".monaco-editor.focused").waitFor();
    await ja.keyboard.insertText("<!-- ここ -->");
    const marked = jaView.editor
      .locator(".view-line")
      .filter({ hasText: "<!-- ここ -->" });
    await marked.waitFor();
    assert.match(
      (await marked.innerText()).replaceAll("\u00a0", " "),
      /<!-- ここ --><url-pattern>\/orders\/\*<\/url-pattern>/,
    );
    await jaView.panel.waitFor({ state: "detached" });

    await jaView.opener.click();
    await jaView.panel
      .getByText("Java を検索するには、web.xml を保存して再検索してください。")
      .waitFor();
    assert.equal(await service.api.read(session.id, descriptor), webXml);
    await jaView.panel
      .getByRole("button", { name: /servlet-name orders/ })
      .click();
    await ja.keyboard.insertText("<!-- 宣言 -->");
    const nameLine = jaView.editor
      .locator(".view-line")
      .filter({ hasText: "<!-- 宣言 -->" });
    await nameLine.waitFor();
    assert.match(
      (await nameLine.innerText()).replaceAll("\u00a0", " "),
      /<!-- 宣言 --><servlet-name>orders<\/servlet-name>/,
    );
    await jaView.opener.click();
    await jaView.panel
      .getByRole("button", { name: /servlet-class example.Orders/ })
      .click();
    await ja.keyboard.insertText("<!-- 型 -->");
    const classLine = jaView.editor
      .locator(".view-line")
      .filter({ hasText: "<!-- 型 -->" });
    await classLine.waitFor();
    assert.match(
      (await classLine.innerText()).replaceAll("\u00a0", " "),
      /<!-- 型 --><servlet-class>example.Orders<\/servlet-class>/,
    );
    await ja.close();

    const en = await browser.newPage({ viewport: { width: 960, height: 680 } });
    const enView = await openWebXml(en, "en");
    await en.getByRole("button", { name: "Actions for this file" }).click();
    await en
      .getByRole("searchbox", { name: "Search file actions" })
      .fill("servlet");
    await enView.opener.click();
    assert.equal(
      await en.getByRole("searchbox", { name: "Search file actions" }).count(),
      0,
    );
    assert.equal(
      await enView.panel
        .getByRole("searchbox", { name: "Search mappings" })
        .evaluate((input) => document.activeElement === input),
      true,
    );
    await enView.panel.getByText("Default servlet", { exact: true }).waitFor();
    await enView.panel
      .getByRole("button", { name: /Empty string \(context root\)/ })
      .waitFor();
    await enView.panel
      .getByText("Invalid URL pattern", { exact: true })
      .waitFor();
    const jsp = enView.panel
      .getByRole("button", { name: /jsp-file \/welcome\.jsp/ })
      .first();
    await jsp.waitFor();
    assert.equal(
      await enView.panel
        .getByText("No declaration in this web.xml", { exact: true })
        .count(),
      2,
    );

    const candidate = enView.panel.getByRole("button", {
      name: /Java source candidate.*orders\/src\/main\/java\/example\/Orders\.java/,
    });
    const hasJdk = jdkCompilerAvailable();
    if (screenshots) {
      if (hasJdk) await candidate.waitFor();
      await en.screenshot({ path: `${screenshots}-en.png` });
    }

    if (hasJdk) {
      await candidate.waitFor();
      const duplicate = join(
        session.cwd,
        "orders/src/main/java/example/Duplicate.java",
      );
      await writeFile(duplicate, javaSource);
      await candidate.click();
      await enView.panel
        .getByRole("alert")
        .getByText(/Search again/)
        .waitFor();
      assert.equal(
        await candidate.evaluate((button) => document.activeElement === button),
        true,
      );
      await enView.panel.getByRole("button", { name: "Search again" }).click();
      await enView.panel
        .getByText("Multiple Java types in this module have that name.")
        .waitFor();
      assert.equal(await candidate.count(), 0);
      await rm(duplicate);
      await enView.panel.getByRole("button", { name: "Search again" }).click();
      await candidate.click();
      const declaration = enView.editor
        .locator(".view-line")
        .filter({ hasText: "public class Orders" });
      await declaration.waitFor();
      await enView.editor.locator(".monaco-editor.focused").waitFor();
      await en.keyboard.insertText("/* candidate */ ");
      const markedJava = declaration.filter({ hasText: "/* candidate */" });
      await markedJava.waitFor();
      assert.match(
        (await markedJava.innerText()).replaceAll("\u00a0", " "),
        /\/\* candidate \*\/ public class Orders/,
      );
    } else {
      await enView.panel.getByText(/requires Java from JDK 17/).waitFor();
      assert.equal(await candidate.count(), 0);
    }
    await en.close();
    const jspPage = await browser.newPage({
      viewport: { width: 1360, height: 820 },
    });
    const jspView = await openWebXml(jspPage, "en");
    await jspView.opener.click();
    await jspView.panel
      .getByRole("button", { name: /jsp-file \/welcome\.jsp/ })
      .first()
      .click();
    await jspPage.keyboard.insertText("<!-- jsp -->");
    const jspLine = jspView.editor
      .locator(".view-line")
      .filter({ hasText: "<!-- jsp -->" });
    await jspLine.waitFor();
    assert.match(
      (await jspLine.innerText()).replaceAll("\u00a0", " "),
      /<!-- jsp --><jsp-file>\/welcome\.jsp<\/jsp-file>/,
    );
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await service.shutdown();
    if (previousWorktrees === undefined) delete process.env.ADE_WORKTREES;
    else process.env.ADE_WORKTREES = previousWorktrees;
    await rm(scratch, { recursive: true, force: true });
  }
});
