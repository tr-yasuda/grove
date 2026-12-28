import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { listenLoopback } from "./fixtures/loopbackServer.ts";
import { waitWithin } from "./fixtures/waitWithin.ts";

const HTTP_WAIT_TIMEOUT_MS = 5_000;
const requestPath = "orders.http";
const route = "/orders?page=2";
const authorization = "Bearer test-order";
const payload = '{"order":"ペン"}';

test("モックに POST を1件届け、使い回されたポートには古いプレビューから送らない", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-http-mock-target-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  const received: {
    port: number;
    request: IncomingMessage;
    body: Promise<string>;
  }[] = [];
  const httpReceive = channel("http.server.request.start");
  function record(message: unknown) {
    if (!message || typeof message !== "object" || !("request" in message))
      return;
    const request = message.request;
    if (!(request instanceof IncomingMessage)) return;
    const port = request.socket.localPort;
    if (port === undefined) return;
    const body = new Promise<string>((resolve) => {
      let text = "";
      request.setEncoding("utf8");
      request.on("data", (chunk: string) => {
        text += chunk;
      });
      request.once("end", () => resolve(text));
      request.once("close", () => resolve(text));
    });
    received.push({ port, request, body });
  }
  httpReceive.subscribe(record);
  try {
    await using source = await listenLoopback(
      createServer((_, response) => {
        response.end("元の送信先");
      }),
      {
        host: "127.0.0.1",
        port: 0,
        timeoutMs: HTTP_WAIT_TIMEOUT_MS,
        description: "元の HTTP 送信先",
      },
    );
    const fileUrl = `http://127.0.0.1:${source.port}${route}`;
    const requestSource = `POST ${fileUrl}\nAuthorization: ${authorization}\nContent-Type: application/json\n\n${payload}\n`;

    await mkdir(repository);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    await writeFile(join(repository, requestPath), requestSource);
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const orders = await service.api.create(repository, "注文API");
    const catalog = await service.api.create(repository, "Catalog API");
    await service.api.httpMockStart(catalog.id, {
      method: "POST",
      path: "/orders",
      status: 200,
      body: '{"catalog":true}',
    });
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

    const browser = await launchChromium();
    try {
      const errors: string[] = [];
      const screenshots = process.env.GROVE_HTTP_MOCK_TARGET_SCREENSHOTS;
      async function openPage(locale: "ja" | "en", width: number) {
        const page = await browser.newPage({
          viewport: { width, height: 810 },
        });
        page.setDefaultTimeout(HTTP_WAIT_TIMEOUT_MS);
        page.on("pageerror", (error) => errors.push(error.message));
        await page.exposeFunction(
          "invoke",
          (method: string, ...args: unknown[]) =>
            dispatchDesktopRequest(handlers, method, args),
        );
        await page.addInitScript(
          ({ id, path, locale }) => {
            localStorage.setItem("current", JSON.stringify(id));
            localStorage.setItem("editing", "true");
            localStorage.setItem("selected", JSON.stringify(path));
            localStorage.setItem("grove.locale", locale);
            window.grove = { invoke: window.invoke, on: () => () => {} };
          },
          { id: orders.id, path: requestPath, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
        return page;
      }

      const page = await openPage("ja", 1320);
      await page
        .getByRole("button", { name: "ローカル API モック", exact: true })
        .click();
      const mockPanel = page.getByRole("region", {
        name: "ローカル API モック",
      });
      await mockPanel
        .getByRole("combobox", { name: "メソッド" })
        .selectOption("POST");
      await mockPanel.getByRole("textbox", { name: "パス" }).fill("/orders");
      await mockPanel
        .getByRole("textbox", { name: "JSON 本文" })
        .fill('{"mock":"注文"}');
      await mockPanel.getByRole("button", { name: "起動する" }).click();
      const mockUrl = await mockPanel
        .getByRole("textbox", { name: "モック URL" })
        .inputValue();
      const mockPort = Number(new URL(mockUrl).port);

      const previewButton = page.getByRole("button", {
        name: "HTTP リクエスト",
        exact: true,
      });
      const panel = page.getByRole("region", { name: "HTTP リクエスト" });
      await previewButton.click();
      await panel.getByText(`POST ${fileUrl}`, { exact: true }).waitFor();
      await panel
        .getByRole("radio", { name: "このセッションのローカル API モック" })
        .check();
      await panel
        .getByText(`POST ${mockUrl}?page=2`, { exact: true })
        .waitFor();
      assert.deepEqual(
        received.map(({ port }) => port),
        [],
      );

      if (screenshots) await page.screenshot({ path: `${screenshots}-ja.png` });

      await panel.getByRole("button", { name: "1件を送信" }).press("Enter");
      await panel.getByText("HTTP 200", { exact: true }).waitFor();
      await panel.getByText('{"mock":"注文"}', { exact: true }).waitFor();
      assert.equal(
        await panel.getByRole("button", { name: "1件を送信" }).count(),
        0,
      );
      assert.deepEqual(
        received.map(({ port }) => port),
        [mockPort],
      );
      const [order] = received;
      assert.equal(order.request.method, "POST");
      assert.equal(order.request.url, route);
      assert.equal(order.request.headers.authorization, authorization);
      assert.equal(
        await waitWithin(
          order.body,
          HTTP_WAIT_TIMEOUT_MS,
          "モックに届いた POST の本文を最後まで受信できませんでした。",
        ),
        payload + "\n",
      );
      assert.equal(
        await readFile(join(orders.cwd, requestPath), "utf8"),
        requestSource,
      );

      const english = await openPage("en", 760);
      const englishPreview = english.getByRole("button", {
        name: "HTTP request",
        exact: true,
      });
      const englishPanel = english.getByRole("region", {
        name: "HTTP request",
      });
      await englishPreview.click();
      await englishPanel
        .getByRole("radio", { name: "Local API mock in this session" })
        .check();
      await englishPanel
        .getByText(`POST ${mockUrl}?page=2`, { exact: true })
        .waitFor();
      if (screenshots)
        await english.screenshot({ path: `${screenshots}-en.png` });

      await page
        .getByRole("button", { name: "ローカル API モック", exact: true })
        .click();
      await mockPanel.getByRole("button", { name: "停止する" }).click();
      await mockPanel.getByText("停止中", { exact: true }).waitFor();

      await using replacement = await listenLoopback(
        createServer((_, response) => {
          response.end("モック停止後にポートを使う別のサービス");
        }),
        {
          host: "127.0.0.1",
          port: mockPort,
          timeoutMs: HTTP_WAIT_TIMEOUT_MS,
          description: "モック停止後にポートを使う HTTP サーバー",
        },
      );
      assert.equal(replacement.port, mockPort);
      await englishPanel
        .getByRole("button", { name: "Send one request" })
        .click();
      await englishPanel
        .getByRole("alert")
        .filter({ hasText: "No request was sent." })
        .waitFor();
      assert.deepEqual(
        received.map(({ port }) => port),
        [mockPort],
      );
      if (screenshots)
        await english.screenshot({ path: `${screenshots}-en-stopped.png` });

      await englishPanel.getByRole("button", { name: "Close" }).click();
      assert.equal(
        await englishPreview.evaluate(
          (button) => document.activeElement === button,
        ),
        true,
      );
      await englishPreview.press("Enter");
      await englishPanel
        .getByText(`POST ${fileUrl}`, { exact: true })
        .waitFor();
      assert.equal(
        await englishPanel
          .getByRole("radio", { name: "Local API mock in this session" })
          .count(),
        0,
      );
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  } finally {
    httpReceive.unsubscribe(record);
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
