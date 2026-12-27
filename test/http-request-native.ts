import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron } from "playwright";
import { logger } from "../src/platform/logger.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const STARTUP_TIMEOUT_MS = 15_000;
const PAGE_ACTION_TIMEOUT_MS = 5_000;
const SOCKET_EVENT_TIMEOUT_MS = 3_000;
const NAVIGATION_TIMEOUT_MS = 3_000;
const root = resolve(import.meta.dirname, "..");
const executablePath: unknown = createRequire(import.meta.url)("electron");
assert(typeof executablePath === "string");
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "grove-http-reload-")));
const profile = join(scratch, "profile");
const repository = join(scratch, "repo");
const worktrees = join(scratch, "worktrees");
process.env.ADE_WORKTREES = worktrees;
const requests = new EventEmitter();
const received: (string | undefined)[] = [];
const server = createServer((request, response) => {
  received.push(request.url);
  requests.emit("accepted", response);
});
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  mkdirSync(profile);
  mkdirSync(repository);
  writeFileSync(
    join(repository, "orders.http"),
    `GET http://127.0.0.1:${address.port}/slow`,
  );
  writeFileSync(
    join(repository, "catalog.yaml"),
    `openapi: 3.1.0
info:
  title: Catalog
  version: 1.0.0
paths:
  /products:
    get:
      responses:
        "200":
          description: OK
`,
  );
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", "orders.http", "catalog.yaml");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const service = new Service(join(profile, "grove.sqlite"), () => {});
  try {
    await service.api.create(repository, "ローカル API");
  } finally {
    await service.shutdown();
    service.store.db.close();
  }
  const app = await _electron.launch({
    executablePath,
    args: [root, `--user-data-dir=${profile}`, ...process.argv.slice(2)],
    cwd: root,
    chromiumSandbox: true,
    timeout: STARTUP_TIMEOUT_MS,
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(PAGE_ACTION_TIMEOUT_MS);
    await page
      .getByRole("region", { name: "セッション一覧" })
      .getByRole("button", { name: /^ローカル API/ })
      .click();
    await page.getByRole("button", { name: "ファイル", exact: true }).click();
    await page.getByTitle("orders.http", { exact: true }).click();

    for (const role of ["reload", "forceReload"]) {
      await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
      await page.getByRole("button", { name: "ローカル API モック" }).click();
      const mock = page.getByRole("region", { name: "ローカル API モック" });
      await mock.getByRole("button", { name: "起動する" }).press("Enter");
      const mockUrl = await mock
        .getByRole("textbox", { name: "モック URL" })
        .inputValue();
      assert.deepEqual(await (await fetch(mockUrl)).json(), { ok: true });
      await page
        .getByRole("button", { name: "HTTP リクエスト" })
        .press("Enter");
      const [[response]] = await Promise.all([
        once(requests, "accepted", {
          signal: AbortSignal.timeout(SOCKET_EVENT_TIMEOUT_MS),
        }),
        page
          .getByRole("region", { name: "HTTP リクエスト" })
          .getByRole("button", { name: "1件を送信" })
          .press("Enter"),
      ]);
      const closed = once(response as ServerResponse, "close", {
        signal: AbortSignal.timeout(SOCKET_EVENT_TIMEOUT_MS),
      }).then(
        () => true,
        () => false,
      );
      const [, navigation] = await Promise.all([
        page.waitForEvent("load"),
        app.evaluate(
          ({ Menu, BrowserWindow }, { menuRole, timeoutMs }) => {
            const item = Menu.getApplicationMenu()
              ?.items.flatMap((root) => root.submenu?.items ?? [])
              .find(
                (entry) => entry.role?.toLowerCase() === menuRole.toLowerCase(),
              );
            const window = BrowserWindow.getAllWindows()[0];
            if (!item?.enabled || !window)
              throw Error(`有効なメニュー項目がありません（${menuRole}）。`);
            return new Promise<{ mainFrame: boolean; sameDocument: boolean }>(
              (accept, reject) => {
                const timer = setTimeout(
                  () =>
                    reject(
                      Error(`${menuRole} で文書が切り替わりませんでした。`),
                    ),
                  timeoutMs,
                );
                window.webContents.once("did-start-navigation", (details) => {
                  clearTimeout(timer);
                  accept({
                    mainFrame: details.isMainFrame,
                    sameDocument: details.isSameDocument,
                  });
                });
                item.click({}, window, window.webContents);
              },
            );
          },
          { menuRole: role, timeoutMs: NAVIGATION_TIMEOUT_MS },
        ),
      ]);
      assert.deepEqual(navigation, { mainFrame: true, sameDocument: false });
      await assert.rejects(
        fetch(mockUrl),
        `${role} の後もモックに接続できます。`,
      );

      assert(
        await closed,
        `${role} で主文書が切り替わった後も古い HTTP 接続が残っています。`,
      );
      assert.equal(
        await page.getByRole("region", { name: "HTTP リクエスト" }).count(),
        0,
      );
    }

    assert.deepEqual(received, ["/slow", "/slow"]);
    logger.info(
      "Electron の Reload と Force Reload で未完了の HTTP 接続が閉じる",
    );

    await page.getByRole("button", { name: "ファイル", exact: true }).click();
    await page.getByTitle("catalog.yaml", { exact: true }).click();
    await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
    await page.getByRole("button", { name: "OpenAPI の操作" }).press("Enter");
    const openApi = page.getByRole("region", { name: "OpenAPI の操作" });
    await openApi
      .getByRole("combobox", { name: "操作" })
      .selectOption({ label: "GET /products" });
    const origin = `http://127.0.0.1:${address.port}`;
    const draft = `GET ${origin}/v1/products`;
    await openApi
      .getByRole("textbox", { name: "ローカルサーバー URL" })
      .fill(`${origin}/v1`);
    await openApi
      .getByRole("button", { name: "下書きをコピー" })
      .press("Enter");
    const modifier = process.platform === "darwin" ? "Meta" : "Control";
    const copyStatus = openApi.getByRole("status");
    await copyStatus.waitFor();
    if ((await copyStatus.innerText()).includes("選択")) {
      await page.keyboard.press(`${modifier}+c`);
      logger.info(
        "Electron のクリップボード拒否時に下書きを選択してコピーする",
      );
    }
    await page.keyboard.press("Escape");
    await page.getByTitle("orders.http", { exact: true }).click();
    await page
      .locator(".gc-file-host .view-line")
      .getByText(`GET ${origin}/slow`, { exact: true })
      .click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("###");
    await page.keyboard.press("Enter");
    await page.keyboard.press(`${modifier}+v`);
    await page
      .locator(".gc-file-host .view-line")
      .getByText(draft, { exact: true })
      .waitFor();
    await page.getByRole("button", { name: "HTTP リクエスト" }).press("Enter");
    await page
      .getByRole("region", { name: "HTTP リクエスト" })
      .getByText(draft, { exact: true })
      .waitFor();
    assert.deepEqual(received, ["/slow", "/slow"]);
    logger.info(
      "Electron で OpenAPI の下書きを貼り付け、送信せずにプレビューする",
    );
    await page
      .getByRole("button", { name: "保存", exact: true })
      .press("Enter");
    await page.getByText("保存済み", { exact: true }).waitFor();
    assert.deepEqual(received, ["/slow", "/slow"]);
  } finally {
    await app.close();
  }
} finally {
  server.closeAllConnections();
  if (server.listening) await server[Symbol.asyncDispose]();
  rmSync(scratch, { recursive: true, force: true });
}
