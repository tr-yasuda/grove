import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { browserSignal } from "./browserSignal.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { listenLoopback } from "./fixtures/loopbackServer.ts";

const operationTimeoutMs = 5_000;
const requestsFile = "modulith.http";
const modules = {
  catalog: {
    displayName: "Shop",
    basePackage: "fixture.shop.catalog",
    nested: [],
    type: "closed",
    shared: false,
    dependencies: [],
  },
  manual: {
    displayName: "Manual",
    basePackage: "fixture.shop.manual",
    nested: [],
    type: "closed",
    shared: false,
    dependencies: [],
  },
  sales: {
    displayName: "Shop",
    basePackage: "fixture.shop.orders",
    nested: [],
    type: "closed",
    shared: false,
    allowedDependencies: ["catalog", "manual"],
    dependencies: [
      {
        target: "catalog",
        types: ["USES_COMPONENT", "EVENT_LISTENER", "ENTITY"],
      },
    ],
  },
};

test("明示送信した Actuator の依存を絞り込み、別の要求へ移ると取り除く", async () => {
  const received: [string | undefined, string | undefined][] = [];
  await using server = await listenLoopback(
    createServer((request, response) => {
      received.push([request.method, request.url]);
      response.setHeader(
        "Content-Type",
        "application/vnd.spring-boot.actuator.v3+json",
      );
      switch (request.url) {
        case "/private/structure":
        case "/actuator/modulith?view=default":
          response.end(JSON.stringify(modules));
          break;
        case "/overflow/modulith":
          response.end(JSON.stringify(modules) + " ".repeat(256 * 1024));
          break;
        case "/unauthorized/modulith":
          response.statusCode = 401;
          response.end('{"error":"Unauthorized"}');
          break;
        default:
          response.statusCode = 404;
          response.end('{"error":"Not Found"}');
      }
    }),
    {
      host: "127.0.0.1",
      port: 0,
      timeoutMs: operationTimeoutMs,
      description: "Spring Modulith 応答を返すテストサーバー",
    },
  );
  const scratch = await mkdtemp(join(tmpdir(), "grove-modulith-dependencies-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  const repository = join(scratch, "repo");
  try {
    const origin = `http://127.0.0.1:${server.port}`;
    const custom = `GET ${origin}/private/structure`;
    const unauthorized = `GET ${origin}/unauthorized/modulith`;
    const missing = `GET ${origin}/actuator/modulith`;
    const oversized = `GET ${origin}/overflow/modulith`;
    const standard = `GET ${origin}/actuator/modulith?view=default`;
    const source = [custom, unauthorized, missing, oversized, standard].join(
      "\n###\n",
    );
    await mkdir(repository);
    await writeFile(join(repository, requestsFile), source);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.api.create(repository, "Spring Modulith");
    const heldResponse = browserSignal(
      "前の Actuator 応答の受信",
      operationTimeoutMs,
    );
    const releaseResponse = deferred<void>();
    const deliveredResponse = browserSignal(
      "前の Actuator 応答の引き渡し",
      operationTimeoutMs,
    );
    let holdNextResponse = false;
    const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
      ...service.api,
      httpSend: async (...args) => {
        const hold = holdNextResponse;
        holdNextResponse = false;
        const result = await service.api.httpSend(...args);
        if (hold) {
          heldResponse.resolve();
          await releaseResponse.promise;
          deliveredResponse.resolve();
        }
        return result;
      },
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
      const screenshots = process.env.GROVE_MODULITH_SCREENSHOTS;
      const errors: string[] = [];
      async function open(locale: "ja" | "en", width: number) {
        const page = await browser.newPage({
          viewport: { width, height: 810 },
        });
        page.setDefaultTimeout(operationTimeoutMs);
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
          { id: session.id, path: requestsFile, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
        return page;
      }

      const ja = await open("ja", 1320);
      const opener = ja.getByRole("button", {
        name: "HTTP リクエスト",
        exact: true,
      });
      const httpPanel = ja.getByRole("region", { name: "HTTP リクエスト" });
      async function preview(line: string) {
        await ja
          .locator(".gc-file-host .view-line")
          .getByText(line, { exact: true })
          .click();
        await opener.press("Enter");
        await httpPanel.getByText(line, { exact: true }).waitFor();
      }
      async function send() {
        await httpPanel
          .getByRole("button", { name: "1件を送信" })
          .press("Enter");
      }

      await preview(custom);
      assert.deepEqual(received, []);
      await send();
      const table = httpPanel.getByRole("table", {
        name: "応答の Spring Modulith 依存関係",
      });
      await httpPanel.getByText("HTTP 200", { exact: true }).waitFor();
      assert.equal(await table.count(), 0);
      await httpPanel
        .getByText("この応答を Spring Modulith として表示")
        .press("Enter");
      await table.waitFor();
      assert.deepEqual(await table.locator("tbody td").allTextContents(), [
        "salesShop",
        "catalogShop",
        "ENTITYEVENT_LISTENERUSES_COMPONENT",
      ]);
      assert.deepEqual(received, [["GET", "/private/structure"]]);
      if (screenshots) await ja.screenshot({ path: `${screenshots}-ja.png` });

      const module = httpPanel.getByRole("combobox", { name: "モジュール" });
      const direction = httpPanel.getByRole("combobox", { name: "方向" });
      const type = httpPanel.getByRole("combobox", { name: "依存種別" });
      await module.selectOption("catalog");
      await direction.selectOption("incoming");
      await type.selectOption("EVENT_LISTENER");
      assert.deepEqual(await table.locator("tbody td").allTextContents(), [
        "salesShop",
        "catalogShop",
        "ENTITYEVENT_LISTENERUSES_COMPONENT",
      ]);
      await direction.selectOption("outgoing");
      await httpPanel
        .getByText("条件に一致する依存関係がありません。")
        .waitFor();
      assert.equal(await table.count(), 0);
      await module.selectOption("manual");
      await httpPanel
        .getByText("fixture.shop.manual", { exact: true })
        .waitFor();
      await httpPanel.press("Escape");
      assert.equal(
        await opener.evaluate((element) => element === document.activeElement),
        true,
      );

      await preview(unauthorized);
      await send();
      await httpPanel.getByText("HTTP 401", { exact: true }).waitFor();
      await httpPanel.getByText(/アクセス権/).waitFor();
      assert.equal(await table.count(), 0);
      await httpPanel.press("Escape");
      await preview(missing);
      await send();
      await httpPanel.getByText("HTTP 404", { exact: true }).waitFor();
      await httpPanel.getByText(/公開設定/).waitFor();
      assert.equal(await table.count(), 0);
      if (screenshots)
        await ja.screenshot({ path: `${screenshots}-ja-error.png` });
      await httpPanel.press("Escape");

      await preview(oversized);
      await send();
      await httpPanel.getByText("HTTP 200", { exact: true }).waitFor();
      await httpPanel.getByText(/完全な応答本文/).waitFor();
      await httpPanel.getByText(/本文は先頭256 KiB/).waitFor();
      assert.equal(await table.count(), 0);
      await httpPanel.press("Escape");

      await preview(custom);
      holdNextResponse = true;
      await send();
      await heldResponse.wait();
      await ja
        .locator(".gc-file-host .view-line")
        .getByText(custom, { exact: true })
        .click();
      await ja.keyboard.press("End");
      await ja.keyboard.insertText("?edited=1");
      await httpPanel.waitFor({ state: "detached" });
      await preview(`${custom}?edited=1`);
      releaseResponse.resolve();
      await deliveredResponse.wait();
      await send();
      await httpPanel.getByText("HTTP 404", { exact: true }).waitFor();
      assert.equal(await table.count(), 0);

      const en = await open("en", 1010);
      await en
        .locator(".gc-file-host .view-line")
        .getByText(standard, { exact: true })
        .click();
      await en
        .getByRole("button", { name: "HTTP request", exact: true })
        .press("Enter");
      const enPanel = en.getByRole("region", { name: "HTTP request" });
      await enPanel
        .getByRole("button", { name: "Send one request" })
        .press("Enter");
      await enPanel
        .getByRole("table", {
          name: "Spring Modulith dependencies in response",
        })
        .waitFor();
      await enPanel
        .getByRole("combobox", { name: "Module" })
        .selectOption("sales");
      await enPanel
        .getByRole("combobox", { name: "Direction" })
        .selectOption("outgoing");
      await enPanel
        .getByRole("combobox", { name: "Dependency type" })
        .selectOption("EVENT_LISTENER");
      for (const name of ["Module", "Direction", "Dependency type"]) {
        const field = enPanel.getByRole("combobox", { name });
        assert.equal(
          await field.evaluate((element: HTMLSelectElement) => {
            const context = document.createElement("canvas").getContext("2d");
            if (!context) return false;
            const style = getComputedStyle(element);
            context.font = style.font;
            const label = element.selectedOptions[0].text.trim();
            const arrowAndPadding =
              14 +
              parseFloat(style.paddingLeft) +
              parseFloat(style.paddingRight);
            return (
              element.clientWidth >=
              context.measureText(label).width + arrowAndPadding
            );
          }),
          true,
          `The selected ${name.toLowerCase()} fits in the narrow view`,
        );
      }
      if (screenshots) await en.screenshot({ path: `${screenshots}-en.png` });

      assert.deepEqual(received, [
        ["GET", "/private/structure"],
        ["GET", "/unauthorized/modulith"],
        ["GET", "/actuator/modulith"],
        ["GET", "/overflow/modulith"],
        ["GET", "/private/structure"],
        ["GET", "/private/structure?edited=1"],
        ["GET", "/actuator/modulith?view=default"],
      ]);
      assert.equal(await service.api.read(session.id, requestsFile), source);
      assert.deepEqual(errors, []);
    } finally {
      releaseResponse.resolve();
      await browser.close();
    }
  } finally {
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
