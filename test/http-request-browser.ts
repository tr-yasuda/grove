import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "../src/service.ts";
import type { Page } from "playwright";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const received: {
  method: string | undefined;
  url: string | undefined;
  fixture: string | string[] | undefined;
  body: string;
}[] = [];
const requests = new EventEmitter();
const server = createServer(async (request, response) => {
  request.setEncoding("utf8");
  let body = "";
  for await (const chunk of request) body += chunk;
  received.push({
    method: request.method,
    url: request.url,
    fixture: request.headers["x-fixture"],
    body,
  });
  if (request.url === "/lost") {
    response.destroy();
    return;
  }
  if (request.url === "/slow") {
    requests.emit("slow", response);
    return;
  }
  response.writeHead(201, { "X-Result": "created" });
  response.end('{"created":true}');
});
const scratch = mkdtempSync(join(tmpdir(), "grove-http-request-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repository = join(scratch, "repo");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  mkdirSync(repository);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  const source = `GET ${origin}/catalog

### 注文を作る
POST ${origin}/orders
Content-Type: application/json
X-Fixture: test

{"name":"ペン"}
### 応答待ち
GET ${origin}/slow
### 応答なし
POST ${origin}/lost`;
  writeFileSync(join(repository, "orders.http"), source);
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repository, "注文API");
  const other = await service.api.create(repository, "カタログAPI");
  writeFileSync(join(other.cwd, "orders.http"), `GET ${origin}/other`);
  const browser = await launchChromium();
  try {
    const page = await browser.newPage({
      viewport: { width: 1320, height: 810 },
    });
    page.setDefaultTimeout(4_000);
    const screenshots = process.env.GROVE_HTTP_SCREENSHOTS;
    const SOCKET_EVENT_TIMEOUT_MS = 3_000;
    const errors: string[] = [];
    async function open(target: Page, id: string, locale: "ja" | "en") {
      target.on("pageerror", (error) => errors.push(error.message));
      await target.exposeFunction(
        "invoke",
        (method: string, ...args: unknown[]) => {
          assert(Object.hasOwn(service.api, method), method);
          const operation: unknown = Reflect.get(service.api, method);
          assert(typeof operation === "function", method);
          return Reflect.apply(operation, service.api, args);
        },
      );
      await target.addInitScript(
        ({ id, locale }) => {
          if (localStorage.getItem("current") === null) {
            localStorage.setItem("current", JSON.stringify(id));
            localStorage.setItem("editing", "true");
            localStorage.setItem("selected", JSON.stringify("orders.http"));
            localStorage.setItem("grove.locale", locale);
          }
          window.grove = { invoke: window.invoke, on: () => () => {} };
        },
        { id, locale },
      );
      await target.goto(new URL("../dist/index.html", import.meta.url).href);
      await target.locator('.gc-file-host[aria-busy="false"]').waitFor();
    }
    await open(page, session.id, "ja");
    await page
      .locator(".gc-file-host .view-line")
      .getByText("X-Fixture: test")
      .click();
    const opener = page.getByRole("button", { name: "HTTP リクエスト" });
    await opener.click();
    const preview = page.getByRole("region", { name: "HTTP リクエスト" });
    await preview.getByText(`POST ${origin}/orders`, { exact: true }).waitFor();
    await preview.getByText('{"name":"ペン"}', { exact: true }).waitFor();
    assert.deepEqual(received, []);
    if (screenshots)
      await page.screenshot({ path: `${screenshots}-ja-preview.png` });
    await preview.getByRole("button", { name: "1件を送信" }).click();
    await preview.getByText("HTTP 201", { exact: true }).waitFor();
    await preview.getByText('{"created":true}', { exact: true }).waitFor();
    assert.deepEqual(received, [
      {
        method: "POST",
        url: "/orders",
        fixture: "test",
        body: '{"name":"ペン"}',
      },
    ]);
    await preview.getByText("応答ヘッダー", { exact: true }).click();
    await preview.getByText("X-Result: created", { exact: false }).waitFor();
    if (screenshots)
      await page.screenshot({ path: `${screenshots}-ja-response.png` });
    await preview.press("Escape");
    assert.equal(await preview.count(), 0);
    assert.equal(
      await opener.evaluate((button) => button === document.activeElement),
      true,
    );

    const requestLine = page
      .locator(".gc-file-host .view-line")
      .getByText(`GET ${origin}/catalog`);
    await requestLine.click();
    await opener.click();
    await preview.getByText(`GET ${origin}/catalog`, { exact: true }).waitFor();
    await requestLine.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText("-draft");
    await preview.waitFor({ state: "detached" });
    await opener.click();
    await preview
      .getByText(`GET ${origin}/catalog-draft`, { exact: true })
      .waitFor();
    assert.equal(await service.api.read(session.id, "orders.http"), source);
    assert.equal(received.length, 1);
    await preview.press("Escape");
    await requestLine.click();
    await page.keyboard.press(
      `${process.platform === "darwin" ? "Meta" : "Control"}+z`,
    );

    await page
      .locator(".gc-file-host .view-line")
      .getByText(`POST ${origin}/lost`)
      .click();
    await opener.click();
    await preview.getByText(`POST ${origin}/lost`, { exact: true }).waitFor();
    await preview.getByRole("button", { name: "1件を送信" }).click();
    await preview
      .getByRole("alert")
      .getByText(/再送する前に、サーバーで処理されたか確認してください/)
      .waitFor();
    await preview.press("Escape");

    async function startSlow() {
      await page
        .locator(".gc-file-host .view-line")
        .getByText(`GET ${origin}/slow`)
        .click();
      await opener.click();
      await preview.getByText(`GET ${origin}/slow`, { exact: true }).waitFor();
      const [[response]] = await Promise.all([
        once(requests, "slow", {
          signal: AbortSignal.timeout(SOCKET_EVENT_TIMEOUT_MS),
        }),
        preview.getByRole("button", { name: "1件を送信" }).click(),
      ]);
      return response as ServerResponse;
    }
    const stopped = await startSlow();
    await Promise.all([
      once(stopped, "close", {
        signal: AbortSignal.timeout(SOCKET_EVENT_TIMEOUT_MS),
      }),
      preview.getByRole("button", { name: "送信を中断" }).click(),
    ]);
    await preview.getByText(/接続を中断しました/).waitFor();
    await preview.press("Escape");

    const switched = await startSlow();
    await Promise.all([
      once(switched, "close", {
        signal: AbortSignal.timeout(SOCKET_EVENT_TIMEOUT_MS),
      }),
      page
        .getByRole("region", { name: "セッション一覧" })
        .getByRole("button", { name: /^カタログAPI/ })
        .click(),
    ]);
    await preview.waitFor({ state: "detached" });

    const english = await browser.newPage({
      viewport: { width: 1020, height: 660 },
    });
    await open(english, other.id, "en");
    const englishPreview = english.getByRole("region", {
      name: "HTTP request",
    });
    await english.getByRole("button", { name: "HTTP request" }).press("Enter");
    await englishPreview
      .getByText(`GET ${origin}/other`, { exact: true })
      .waitFor();
    if (screenshots)
      await english.screenshot({ path: `${screenshots}-en-narrow.png` });
    await englishPreview
      .getByRole("button", { name: "Send one request" })
      .press("Enter");
    await englishPreview.getByText("HTTP 201", { exact: true }).waitFor();
    await englishPreview
      .getByText('{"created":true}', { exact: true })
      .waitFor();
    if (screenshots)
      await english.screenshot({ path: `${screenshots}-en-response.png` });
    assert.deepEqual(
      received.map(({ url }) => url),
      ["/orders", "/lost", "/slow", "/slow", "/other"],
    );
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
