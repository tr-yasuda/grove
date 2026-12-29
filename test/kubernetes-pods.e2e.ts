import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import {
  fixtureKubernetes,
  fixturePod,
  fixturePodPath,
} from "./fixtures/kubernetesApi.ts";
import { fixtureKubernetesSession } from "./fixtures/kubernetesSession.ts";

test("Chromium で日英の Pod 状態と既定・直前ログをキーボードで開く", async (context) => {
  const resources = new AsyncDisposableStack();
  context.after(() => resources.disposeAsync());
  const root = mkdtempSync(join(tmpdir(), "grove-kubernetes-chromium-"));
  resources.defer(() => rmSync(root, { recursive: true, force: true }));
  const requests: string[] = [];
  const service = new Service(
    join(root, "profile.sqlite"),
    () => {},
    undefined,
    async () => true,
  );
  resources.defer(async () => {
    try {
      await service.shutdown();
    } finally {
      service.store.db.close();
    }
  });
  const session = await fixtureKubernetesSession(
    service,
    root,
    "Receipts / 領収書",
  );
  const api = await fixtureKubernetes(root, (request, response) => {
    const address = new URL(request.url ?? "", "https://kube-fixture.invalid");
    requests.push(address.pathname);
    assert.equal(request.method, "GET");
    assert.equal(request.headers.authorization, "Bearer fixture-access");
    if (address.pathname === fixturePodPath + "/log") {
      response.setHeader("content-type", "text/plain");
      response.end(
        address.searchParams.get("previous") === "true"
          ? "2026-12-29T09:42:06Z ERROR database connection reset\n2026-12-29T09:42:06Z INFO worker stopped\n"
          : "2026-12-29T09:43:12Z INFO worker restarted\n2026-12-29T09:43:13Z INFO <img src=x> is literal\n2026-12-29T09:43:14Z INFO 受付を再開しました\n",
      );
    } else if (address.pathname === fixturePodPath) {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(fixturePod));
    } else {
      response.writeHead(404).end();
    }
  });

  resources.defer(() => api.close());

  async function open(page: Page, locale: "en" | "ja") {
    page.setDefaultTimeout(10_000);
    await page.exposeFunction(
      "fixtureBridge",
      (method: string, ...args: unknown[]) =>
        dispatchDesktopRequest(
          {
            ...service.api,
            choose: async () => undefined,
            pluginCatalog: async () => "",
            flushDraftStorage: () => {},
            reloadRenderer: async () => {},
            setDialogLanguage: () => {},
            terminal: async () => {},
            input: () => {},
            terminalDrained: () => {},
          },
          method,
          args,
        ),
    );
    await page.addInitScript(
      ({ locale, session }) => {
        localStorage.setItem("current", JSON.stringify(session));
        localStorage.setItem("grove.locale", locale);
        window.grove = {
          invoke: (method, ...args) =>
            Reflect.apply(Reflect.get(window, "fixtureBridge"), window, [
              method,
              ...args,
            ]),
          on: () => () => {},
        };
      },
      { locale, session: session.id },
    );
    await page.goto(new URL("../dist/index.html", import.meta.url).href);
  }

  const browser = await launchChromium();
  resources.defer(() => browser.close());
  for (const locale of ["ja", "en"] as const) {
    const en = locale === "en";
    const page = await browser.newPage({
      viewport: en ? { width: 620, height: 780 } : { width: 1440, height: 900 },
    });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await open(page, locale);
    const prior = page.getByRole("button", {
      name: en ? "Command palette" : "コマンドパレット",
      exact: true,
    });
    await prior.press("Enter");
    const command = page.getByRole("combobox", {
      name: en ? "Command palette" : "コマンドパレット",
    });
    await command.fill("Kubernetes Pod");
    await page
      .getByRole("option", { name: "Kubernetes Pod", exact: false })
      .waitFor();
    await command.press("Enter");
    const panel = page.getByRole("dialog", {
      name: "Kubernetes Pod",
      exact: true,
    });
    const serverField = panel.getByRole("textbox", {
      name: en ? "API server" : "API サーバー",
    });
    await serverField.fill(api.server);
    await panel
      .getByRole("textbox", { name: en ? "Namespace" : "名前空間" })
      .fill("payments");
    const pod = panel.getByRole("textbox", {
      name: en ? "Pod name" : "Pod 名",
    });
    if (en) {
      await pod.fill("receipts_7");
      await panel.getByRole("button", { name: "Get status" }).press("Enter");
      await panel
        .getByRole("alert")
        .getByText(/dot-separated part/)
        .waitFor();
      assert.equal(requests.length, 4);
    }
    await pod.fill("receipts-7");
    await panel
      .getByText(en ? "Authentication and CA" : "認証と CA", { exact: true })
      .click();
    await panel
      .getByLabel(en ? "Bearer token" : "Bearer トークン")
      .fill("fixture-access");
    await panel
      .getByRole("textbox", {
        name: en ? "CA certificate (PEM)" : "CA 証明書（PEM）",
      })
      .fill(api.ca);
    await panel
      .getByText(en ? "Authentication and CA" : "認証と CA", { exact: true })
      .click();
    assert.equal(requests.length, en ? 4 : 0);
    await panel
      .getByRole("button", { name: en ? "Get status" : "状態を取得" })
      .press("Enter");
    await panel.getByText("Running", { exact: true }).waitFor();
    await panel
      .getByRole("combobox", { name: en ? "Container" : "コンテナ" })
      .selectOption("metrics");
    await panel
      .getByText(en ? /depending on its state/ : /直前の終了ログが返る場合/)
      .waitFor();
    if (en)
      await panel
        .getByRole("combobox", { name: "Log source" })
        .selectOption("previous");
    await panel
      .getByRole("button", { name: en ? "Get logs" : "ログを取得" })
      .press("Enter");
    const logs = panel.locator("pre");
    await panel
      .getByText(en ? /database connection reset/ : /受付を再開しました/)
      .waitFor();
    assert.equal(await logs.locator("img").count(), 0);
    const screenshot = process.env.GROVE_KUBERNETES_SCREENSHOTS;
    if (screenshot)
      await page.screenshot({ path: `${screenshot}-${locale}.png` });
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
    await page.waitForFunction(
      () =>
        document.activeElement?.getAttribute("title") ===
        (document.documentElement.lang === "en"
          ? "Command palette"
          : "コマンドパレット"),
    );
    assert.deepEqual(errors, []);
    await page.close();
  }
  assert.equal(requests.filter((path) => path.endsWith("/log")).length, 2);
});
