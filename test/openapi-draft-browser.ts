import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { openApiSharedParameters } from "./fixtures/openApiSharedParameters.ts";

const requests: { method: string | undefined; url: string | undefined }[] = [];
const server = createServer((request, response) => {
  requests.push({ method: request.method, url: request.url });
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.end('{"available":true}');
});
const scratch = mkdtempSync(join(tmpdir(), "grove-openapi-draft-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repository = join(scratch, "repo");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});

try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const originalRequests = `GET ${origin}/existing`;
  const specification = `openapi: 3.1.0
info:
  title: Catalog
  version: 1.0.0
servers:
  - url: ${origin}/from-spec
paths:
  /from-disk:
    get:
      responses:
        "200":
          description: OK
`;
  mkdirSync(repository);
  writeFileSync(join(repository, "catalog.yaml"), specification);
  writeFileSync(join(repository, "requests.http"), originalRequests);
  writeFileSync(
    join(repository, "catalog.json"),
    JSON.stringify(
      {
        openapi: "3.1.1",
        info: { title: "Catalog", version: "1.0.0" },
        servers: [{ url: `${origin}/from-spec` }],
        security: [{ apiKey: [] }],
        paths: {
          "/private": { get: {} },
          "/external": {
            get: {
              security: [],
              parameters: [{ $ref: `${origin}/external-input` }],
            },
          },
          "/unresolved": { $ref: `${origin}/external-path` },
          "/products/{id}": {
            get: {
              security: [],
              parameters: [
                { $ref: "#/components/parameters/id" },
                {
                  name: "tag",
                  in: "query",
                  required: true,
                  schema: { type: "string" },
                },
              ],
            },
          },
        },
        components: {
          parameters: {
            id: {
              name: "id",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          },
        },
      },
      undefined,
      2,
    ),
  );
  writeFileSync(
    join(repository, "catalog-complex.json"),
    JSON.stringify(openApiSharedParameters(164)),
  );
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repository, "カタログ");
  const other = await service.api.create(repository, "別のカタログ");
  writeFileSync(
    join(other.cwd, "catalog.yaml"),
    specification.replace("/from-disk", "/other-session"),
  );
  const browser = await launchChromium();
  try {
    const errors: string[] = [];
    async function open(
      page: Page,
      locale: "ja" | "en",
      path = "catalog.yaml",
    ) {
      page.setDefaultTimeout(5_000);
      page.on("pageerror", (error) => errors.push(error.message));
      await page.exposeFunction(
        "invoke",
        (method: string, ...args: unknown[]) => {
          assert(Object.hasOwn(service.api, method), method);
          const operation: unknown = Reflect.get(service.api, method);
          assert(typeof operation === "function", method);
          return Reflect.apply(operation, service.api, args);
        },
      );
      await page.addInitScript(
        ({ id, locale, path }) => {
          localStorage.setItem("current", JSON.stringify(id));
          localStorage.setItem("editing", "true");
          localStorage.setItem("selected", JSON.stringify(path));
          localStorage.setItem("grove.locale", locale);
          window.grove = { invoke: window.invoke, on: () => () => {} };
        },
        { id: session.id, locale, path },
      );
      await page.goto(new URL("../dist/index.html", import.meta.url).href);
      await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
    }

    const page = await browser.newPage({
      viewport: { width: 1320, height: 810 },
    });
    await open(page, "ja");
    const modifier = process.platform === "darwin" ? "Meta" : "Control";
    async function pasteDraft(target: Page, request: string) {
      await target
        .locator(".gc-file-host .view-line")
        .getByText(originalRequests, { exact: true })
        .click();
      await target.keyboard.press(`${modifier}+End`);
      await target.keyboard.press("Enter");
      await target.keyboard.insertText("###");
      await target.keyboard.press("Enter");
      await target.keyboard.press(`${modifier}+v`);
      await target
        .locator(".gc-file-host .view-line")
        .getByText(request)
        .waitFor();
    }
    await page
      .locator(".gc-file-host .view-line")
      .getByText("/from-disk", { exact: false })
      .click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+End");
    await page.keyboard.insertText("  /from-buffer:");
    const opener = page.getByRole("button", { name: "OpenAPI の操作" });
    await opener.click();
    const panel = page.getByRole("region", { name: "OpenAPI の操作" });
    const operation = panel.getByRole("combobox", { name: "操作" });
    await operation.selectOption({ label: "GET /from-buffer" });
    await panel
      .getByRole("textbox", { name: "ローカルサーバー URL" })
      .fill(`${origin}/dev-api`);
    const draft = panel.getByRole("textbox", { name: ".http 下書き" });
    const expected = `GET ${origin}/dev-api/from-buffer`;
    assert.equal(await draft.inputValue(), expected);
    assert.deepEqual(requests, []);
    assert.equal(
      await service.api.read(session.id, "catalog.yaml"),
      specification,
    );

    const screenshots = process.env.GROVE_OPENAPI_SCREENSHOTS;
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await panel.getByRole("button", { name: "下書きをコピー" }).click();
    await panel.getByText(".http ファイルに貼り付けてください。").waitFor();
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      expected,
    );
    if (screenshots) await page.screenshot({ path: `${screenshots}-ja.png` });

    await page.keyboard.press("Escape");
    assert.equal(await panel.count(), 0);
    assert.equal(
      await opener.evaluate((button) => button === document.activeElement),
      true,
    );
    await page.getByRole("button", { name: "ファイル", exact: true }).click();
    page.once("dialog", (leave) => {
      assert.match(leave.message(), /未保存の変更/);
      void leave.accept();
    });
    await page.getByTitle("requests.http", { exact: true }).click();
    await pasteDraft(page, expected);
    await page.getByRole("button", { name: "HTTP リクエスト" }).click();
    const preview = page.getByRole("region", { name: "HTTP リクエスト" });
    await preview.getByText(expected, { exact: true }).waitFor();
    await page
      .locator(".gc-file-host .view-line")
      .getByText(originalRequests)
      .waitFor();
    if (screenshots)
      await page.screenshot({ path: `${screenshots}-ja-preview.png` });
    assert.deepEqual(requests, []);
    assert.equal(
      await service.api.read(session.id, "requests.http"),
      originalRequests,
    );
    await preview.getByRole("button", { name: "1件を送信" }).click();
    await preview.getByText("HTTP 200", { exact: true }).waitFor();
    assert.deepEqual(requests, [
      { method: "GET", url: "/dev-api/from-buffer" },
    ]);

    const english = await browser.newPage({
      viewport: { width: 1020, height: 660 },
    });
    await english.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: () =>
            Promise.reject(new DOMException("Denied", "NotAllowedError")),
        },
      });
    });
    await open(english, "en", "catalog-complex.json");
    const englishOpener = english.getByRole("button", {
      name: "OpenAPI operations",
    });
    await englishOpener.press("Enter");
    const englishPanel = english.getByRole("region", {
      name: "OpenAPI operations",
    });
    await englishPanel.getByRole("alert").waitFor();
    assert.match(
      await englishPanel.getByRole("alert").innerText(),
      /more than 16,384 parameters/,
    );
    assert.equal(await englishPanel.getByRole("combobox").count(), 0);
    await english.getByRole("button", { name: "Files", exact: true }).click();
    await english.getByTitle("catalog.json", { exact: true }).click();
    await english.locator('.gc-file-host[aria-busy="false"]').waitFor();
    await englishOpener.press("Enter");
    const englishOperation = englishPanel.getByRole("combobox", {
      name: "Operation",
    });
    assert.equal(
      await englishOperation.evaluate(
        (field) => field === document.activeElement,
      ),
      true,
    );
    await englishOperation.selectOption({ label: "GET /private" });
    await englishPanel.getByText(/requires authentication/).waitFor();
    assert.equal(
      await englishPanel.getByRole("button", { name: "Copy draft" }).count(),
      0,
    );
    await englishOperation.selectOption({ label: "GET /external" });
    await englishPanel.getByText(/cannot be resolved in this file/).waitFor();
    await englishPanel
      .getByText("Unresolved path definitions", { exact: true })
      .click();
    await englishPanel.getByText("/unresolved", { exact: true }).waitFor();
    await englishPanel
      .getByText("Unresolved path definitions", { exact: true })
      .click();
    await englishOperation.selectOption({ label: "GET /products/{id}" });
    const serverField = englishPanel.getByRole("textbox", {
      name: "Local server URL",
    });
    const productId = englishPanel.getByRole("textbox", { name: "Path id" });
    const tag = englishPanel.getByRole("textbox", { name: "Query tag" });
    const englishDraft = englishPanel.getByRole("textbox", {
      name: ".http draft",
    });
    await serverField.fill(`${origin}/v1`);
    await productId.fill("A/B");
    assert.equal(await englishDraft.count(), 0);
    const emptyTag = englishPanel.getByRole("checkbox", {
      name: "Use an empty value for tag",
    });
    await emptyTag.check();
    assert.equal(
      await englishDraft.inputValue(),
      `GET ${origin}/v1/products/A%2FB?tag=`,
    );
    await emptyTag.uncheck();
    assert.equal(await englishDraft.count(), 0);
    await tag.fill("red & blue");
    assert.equal(
      await englishDraft.inputValue(),
      `GET ${origin}/v1/products/A%2FB?tag=red%20%26%20blue`,
    );
    await serverField.fill("https://example.invalid");
    assert.equal(await englishDraft.count(), 0);
    await serverField.fill(`${origin}/v1`);
    await productId.fill("..");
    assert.equal(await englishDraft.count(), 0);
    await productId.fill("A/B");
    await englishPanel
      .getByRole("button", { name: "Copy draft" })
      .press("Enter");
    const manualCopy = englishPanel
      .getByRole("status")
      .filter({ hasText: /\S/ });
    await manualCopy.waitFor();
    assert.match(await manualCopy.innerText(), /Press Ctrl\/Cmd\+C/);
    assert.equal(
      await englishDraft.evaluate((element: HTMLTextAreaElement) =>
        element.value.slice(element.selectionStart, element.selectionEnd),
      ),
      await englishDraft.inputValue(),
    );
    if (screenshots)
      await english.screenshot({ path: `${screenshots}-en-narrow.png` });
    const fallbackDraft = await englishDraft.inputValue();
    await english.keyboard.press(`${modifier}+c`);
    await english.keyboard.press("Escape");
    await english.getByRole("button", { name: "Files", exact: true }).click();
    await english.getByTitle("requests.http", { exact: true }).click();
    await pasteDraft(english, fallbackDraft);
    assert.equal(
      await service.api.read(session.id, "requests.http"),
      originalRequests,
    );
    english.once("dialog", (leave) => {
      assert.match(leave.message(), /unsaved changes/);
      void leave.accept();
    });
    await english.getByTitle("catalog.json", { exact: true }).click();
    await english.locator('.gc-file-host[aria-busy="false"]').waitFor();
    await englishOpener.press("Enter");
    await englishOperation.selectOption({ label: "GET /products/{id}" });
    await serverField.fill(`${origin}/stale`);

    await english
      .getByRole("region", { name: "Session list" })
      .getByRole("button", { name: /^別のカタログ/ })
      .click();
    await englishPanel.waitFor({ state: "detached" });
    await english.getByRole("button", { name: "Files", exact: true }).click();
    await english.getByTitle("catalog.yaml", { exact: true }).click();
    await english.locator('.gc-file-host[aria-busy="false"]').waitFor();
    await englishOpener.press("Enter");
    await english.setViewportSize({ width: 1020, height: 540 });
    await englishOperation.selectOption({ label: "GET /other-session" });
    assert.equal(await serverField.inputValue(), "");
    await serverField.fill(origin);
    assert.equal(
      await englishDraft.inputValue(),
      `GET ${origin}/other-session`,
    );

    const editor = english.locator('.gc-file-host[aria-busy="false"]');
    await editor.getByRole("textbox").focus();
    await english.keyboard.press(
      process.platform === "darwin" ? "Meta+ArrowUp" : "Control+Home",
    );
    for (const line of specification.split("\n")) {
      if (line.includes("/from-disk")) break;
      await english.keyboard.press("ArrowDown");
    }
    await english.keyboard.press("End");
    const target = editor
      .locator(".view-line")
      .filter({ hasText: "/other-session:" });
    await target.waitFor();
    if (screenshots)
      await english.screenshot({ path: `${screenshots}-en-operation.png` });
    assert.equal(await englishPanel.isVisible(), true);
    await english.keyboard.insertText(" # changed");
    await englishPanel.waitFor({ state: "detached" });
    await target.filter({ hasText: /other-session:\s+#\s+changed/ }).waitFor();
    assert.equal(
      await service.api.read(other.id, "catalog.yaml"),
      specification.replace("/from-disk", "/other-session"),
    );
    assert.deepEqual(requests, [
      { method: "GET", url: "/dev-api/from-buffer" },
    ]);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
} finally {
  server.closeAllConnections();
  if (server.listening) await server[Symbol.asyncDispose]();
  service.store.db.close();
  rmSync(scratch, { recursive: true, force: true });
}
