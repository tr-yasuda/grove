import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, request } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { BaseWindow, MessageBoxSyncOptions } from "electron";
import { _electron } from "playwright";
import { Service } from "../src/service.ts";
import { logger } from "../src/platform/logger.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { installVite } from "./fixtures/vitePreviewInstallation.ts";

const root = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const executablePath: unknown = require("electron");
assert(typeof executablePath === "string");
const scratch = realpathSync(
  mkdtempSync(join(tmpdir(), "grove-vite-preview-")),
);
const profile = join(scratch, "profile");
const repo = join(scratch, "repo");
const screenshot = process.env.GROVE_VITE_SCREENSHOT;
const TEST_APP_QUIT_TIMEOUT_MS = 15_000;
const quitConfirmation = join(scratch, "quit-confirmed");
const pageTitle = "Vite preview fixture";
const indexHtml = `<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<h1>${pageTitle}</h1>
<button id="throw-exception" disabled>例外を発生させる</button>
<button id="pretend-source" disabled>スクリプト URL を偽装する</button>
<button id="throw-js-exception" disabled>JavaScript の例外を発生させる</button>
<button id="throw-simple-exception" disabled>単純な JavaScript の例外を発生させる</button>
<button onclick="import('./env-exception.ts')">Vite 環境変数を読む TypeScript の例外を発生させる</button>
<button onclick="import('./env-exception.js')">Vite 環境変数を読む JavaScript の例外を発生させる</button>
<button onclick="fetch('/fixture-error')">HTTP 503 を発生させる</button>
<a href="/fixture-error">HTTP 503 のページを開く</a>
<button onclick="document.querySelector('output').textContent = window.open(location.href) ? 'opened' : 'blocked'">ポップアップを試す</button>
<output></output>
<input aria-label="確認用フォーム" oninput="window.onbeforeunload = (event) => { event.preventDefault(); event.returnValue = ''; }">
<script type="module" src="./marker.js"></script>
<script type="module" src="./exception.ts"></script>
<script type="module" src="./exception.js"></script>
<script type="module" src="./simple.js"></script>
`;
const exceptionTs = `const trigger = document.querySelector<HTMLButtonElement>("#throw-exception")!;
trigger.addEventListener("click", () => {
  debugger;
  throw new Error("fixture exception");
});
trigger.disabled = false;
const synthetic = document.querySelector<HTMLButtonElement>("#pretend-source")!;
synthetic.addEventListener("click", () => {
  const map = btoa(JSON.stringify({ version: 3, sources: ["exception.ts"], sourcesContent: ["fixture"], mappings: "AAAA" }));
  eval("throw Error('fixture synthetic');\\n//# sourceMappingURL=data:application/json;base64," + map + "\\n//# sourceURL=" + import.meta.url);
});
synthetic.disabled = false;
`;
const exceptionJs = `\uFEFFimport "./dependency.js";
const trigger = document.querySelector("#throw-js-exception");
trigger.onclick = () => {
  throw new Error("fixture JavaScript exception");
};
trigger.disabled = false;
`;
const simpleJs = `const trigger = document.querySelector("#throw-simple-exception");
trigger.onclick = () => {
  throw new Error("fixture simple exception");
};
trigger.disabled = false;
`;
const envException = `if (import.meta.env.DEV) throw new Error(
  "fixture environment exception"
);
`;

process.env.ADE_WORKTREES = join(scratch, "worktrees");

function unauthorizedUpgrade(socketUrl: string, origin: string) {
  return new Promise<number | undefined>((resolve, reject) => {
    const handshake = request(socketUrl.replace(/^ws:/, "http:"), {
      signal: AbortSignal.timeout(4_000),
      headers: {
        Origin: origin,
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Protocol": "vite-hmr",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
      },
    });
    handshake.once("error", reject);
    handshake.once("upgrade", (response, socket) => {
      socket.destroy();
      resolve(response.statusCode);
    });
    handshake.once("response", (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    handshake.end();
  });
}

try {
  mkdirSync(profile);
  mkdirSync(repo);
  writeFileSync(join(repo, "index.html"), indexHtml);
  writeFileSync(join(repo, "exception.ts"), exceptionTs);
  writeFileSync(join(repo, "exception.js"), exceptionJs);
  writeFileSync(join(repo, "simple.js"), simpleJs);
  writeFileSync(join(repo, "env-exception.ts"), envException);
  writeFileSync(join(repo, "env-exception.js"), envException);
  writeFileSync(join(repo, "dependency.js"), "export const fixture = true;\n");
  writeFileSync(
    join(repo, "marker.js"),
    `
import { createHotContext } from "/@vite/client";
createHotContext("/marker.js").on("vite:ws:connect", ({ webSocket }) => {
  globalThis.fixtureSocketUrl = webSocket.url;
  document.documentElement.dataset.viteConnected = "true";
});
`,
  );
  writeFileSync(
    join(repo, "vite.config.mjs"),
    `
export default {
  server: { port: 5173 },
  plugins: [{
    name: 'http-status-fixture',
    configureServer(server) {
      server.middlewares.use('/fixture-error', (_request, response) => response.writeHead(503).end());
    },
  }],
};`,
  );

  writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "preview fixture");
  const service = new Service(join(profile, "grove.sqlite"), () => {});
  let cwdA: string;
  try {
    const a = await service.api.create(repo, "Vite A");
    const b = await service.api.create(repo, "Vite B");
    cwdA = a.cwd;
    installVite(a.cwd);
    installVite(b.cwd);
    writeFileSync(join(b.cwd, "index.html"), "<h1>Vite B fixture</h1>");
  } finally {
    await service.shutdown();
    service.store.db.close();
  }

  const app = await _electron.launch({
    executablePath,
    args: [root, `--user-data-dir=${profile}`, ...process.argv.slice(2)],
    cwd: root,
    chromiumSandbox: true,
    timeout: 15_000,
  });
  let completed = false;
  let shutdownEndpoint: URL | undefined;
  let closeError: unknown;
  const fixtureApp = app.process();
  async function killFixture() {
    if (fixtureApp.exitCode !== null || fixtureApp.signalCode !== null) return;
    const exited = once(fixtureApp, "exit");
    fixtureApp.kill("SIGKILL");
    await exited;
  }
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(4_000);
    const tools = page.getByRole("region", { name: "Vite プレビュー" });
    const reviewLaunch = tools.getByRole("button", { name: "起動を確認" });
    const approve = page.getByRole("dialog", { name: "Vite の起動を確認" });
    const launch = approve.getByRole("button", {
      name: "起動する",
      exact: true,
    });
    async function select(name: "A" | "B") {
      await page
        .getByRole("region", { name: "セッション一覧" })
        .getByRole("button", { name: new RegExp(`^Vite ${name}`) })
        .click();
    }
    async function startPreview() {
      const [preview] = await Promise.all([
        app.waitForEvent("window", { timeout: 8_000 }),
        launch.press("Enter"),
      ]);
      preview.setDefaultTimeout(4_000);
      return preview;
    }
    async function expectExceptionLine(token = "throw new Error(") {
      await page.waitForFunction((token) => {
        const editor = document.querySelector(".gc-file-host");
        const cursor = editor?.querySelector(".cursors-layer .cursor");
        const target = Array.from(
          editor?.querySelectorAll(".view-line") ?? [],
        ).find((line) =>
          line.textContent?.replaceAll("\u00a0", " ").includes(token),
        );
        if (!cursor || !target || !editor?.contains(document.activeElement))
          return false;
        let column =
          target.textContent?.replaceAll("\u00a0", " ").indexOf("new Error(") ??
          -1;
        if (column < 0) return false;
        const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const length = node.textContent?.length ?? 0;
          if (column <= length) {
            const range = document.createRange();
            range.setStart(node, column);
            range.collapse(true);
            const expected = range.getBoundingClientRect();
            const actual = cursor.getBoundingClientRect();
            return (
              Math.abs(actual.top - target.getBoundingClientRect().top) < 3 &&
              Math.abs(actual.left - expected.left) < 3
            );
          }
          column -= length;
        }
        return false;
      }, token);
    }
    await select("A");
    const toggle = page.getByRole("button", {
      name: /^Vite プレビュー/,
    });
    await toggle.waitFor();
    assert.equal(await tools.count(), 0);
    await toggle.press("Enter");
    await reviewLaunch.press("Enter");
    await approve.waitFor();
    assert.equal(app.windows().length, 1);
    if (screenshot)
      await page.screenshot({ path: `${screenshot}-ja-approval.png` });
    await approve.getByText(cwdA, { exact: true }).waitFor();
    await approve
      .getByRole("button", { name: "キャンセル", exact: true })
      .press("Enter");
    await approve.waitFor({ state: "hidden" });
    const returnedFocus = await reviewLaunch.evaluate(
      (button) => document.activeElement === button,
    );
    assert.equal(app.windows().length, 1);

    await reviewLaunch.press("Enter");
    await launch.waitFor();
    const configPath = join(cwdA, "vite.config.mjs");
    writeFileSync(configPath, readFileSync(configPath, "utf8") + "\n");
    await launch.press("Enter");
    await tools
      .getByRole("alert")
      .getByText("起動対象が変わりました。起動を確認し直してください。")
      .waitFor();
    assert.equal(app.windows().length, 1);

    await reviewLaunch.press("Enter");
    const a = await startPreview();
    await a.getByRole("heading", { name: pageTitle }).waitFor();
    await a.waitForLoadState("domcontentloaded");
    const aUrl = new URL(a.url());
    assert.equal(aUrl.hostname, "127.0.0.1");
    assert.equal(await a.evaluate(() => Object.hasOwn(window, "grove")), false);
    assert.equal(
      await a.evaluate(() => Object.hasOwn(window, "require")),
      false,
    );
    assert.equal(
      await app.evaluate(
        ({ BrowserWindow }, url) =>
          BrowserWindow.getAllWindows()
            .find((window) => window.webContents.getURL() === url)
            ?.webContents.session.getStoragePath(),
        aUrl.href,
      ),
      null,
    );
    assert.equal((await fetch(aUrl)).status, 403);
    await a.evaluate(() => {
      document.cookie = "fixture=preview-A; SameSite=Strict";
    });
    assert.equal(await a.evaluate(() => document.cookie), "fixture=preview-A");
    assert.equal(
      await a.evaluate(
        async () =>
          (await navigator.permissions.query({ name: "geolocation" })).state,
      ),
      "denied",
    );

    await a
      .locator('html[data-vite-connected="true"]')
      .waitFor({ state: "attached" });
    const socketUrl: unknown = await a.evaluate(() =>
      Reflect.get(globalThis, "fixtureSocketUrl"),
    );
    assert(typeof socketUrl === "string");
    assert(new URL(socketUrl).origin === aUrl.origin.replace(/^http:/, "ws:"));
    assert.equal(await unauthorizedUpgrade(socketUrl, aUrl.origin), 403);
    await tools.getByText(/JavaScript 例外 0 件 · HTTP エラー 0 件/).waitFor();
    await a
      .getByRole("button", { name: "例外を発生させる", exact: true })
      .click();
    await tools.getByText(/JavaScript 例外 1 件 · HTTP エラー 0 件/).waitFor();
    const openException = tools.getByRole("button", {
      name: "例外のソースを開く",
    });
    await openException.press("Enter");
    await expectExceptionLine();
    if (screenshot)
      await page.screenshot({ path: `${screenshot}-ja-source.png` });
    await a.getByRole("button", { name: "HTTP 503 を発生させる" }).click();
    await tools
      .getByText(/JavaScript 例外 1 件 · HTTP エラー 1 件 \(503\)/)
      .waitFor();
    await a.getByRole("button", { name: "ポップアップを試す" }).click();
    await a.getByText("blocked", { exact: true }).waitFor();
    assert.equal(app.windows().length, 2);
    if (screenshot) {
      await a.screenshot({ path: `${screenshot}-ja-page.png` });
      await page.screenshot({ path: `${screenshot}-ja-status.png` });
    }

    await toggle.press("Enter");
    await tools.waitFor({ state: "hidden" });
    await page
      .getByRole("button", { name: "Vite プレビュー（実行中）" })
      .waitFor();
    if (screenshot)
      await page.screenshot({ path: `${screenshot}-ja-collapsed.png` });
    assert.equal(app.windows().length, 2);
    await toggle.press("Enter");
    await tools.getByRole("button", { name: "再読み込み" }).waitFor();

    await page.getByTitle("index.html", { exact: true }).click();
    await page.locator('.grove-code .gc-host[aria-busy="false"]').waitFor();
    const indexPath = join(cwdA, "index.html");
    const draftLine = page.locator(".gc-file-host .view-line").first();
    const draft = "Vite draft";
    await draftLine.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(` <!-- ${draft} -->`);
    await openException.press("Enter");
    await page
      .getByText(/編集中のファイルを保存してから、例外のソースを開いてください/)
      .waitFor();
    const expectEditorText = (text: string) =>
      page.waitForFunction(
        (text) =>
          document
            .querySelector(".gc-file-host .view-lines")
            ?.textContent?.replaceAll("\u00a0", " ")
            .includes(text),
        text,
      );
    await expectEditorText(draft);
    assert.equal(readFileSync(indexPath, "utf8"), indexHtml);
    await draftLine.click();
    await page.keyboard.press("Control+s");
    await page
      .locator(".gc-bar")
      .getByText(/保存済み/)
      .waitFor();
    assert(readFileSync(indexPath, "utf8").includes(draft));

    const sourcePath = join(cwdA, "exception.ts");
    writeFileSync(sourcePath, `\n${exceptionTs}`);
    await openException.press("Enter");
    await page.getByText(/現在の例外とソースを照合できませんでした/).waitFor();
    await tools
      .getByText(/ソースを確認できません。再読み込み後に例外を再現してください/)
      .waitFor();
    await expectEditorText(pageTitle);
    await a
      .getByRole("button", { name: "例外を発生させる", exact: true })
      .click();
    await tools.getByText(/JavaScript 例外 2 件/).waitFor();
    await tools
      .getByText(/ソースを確認できません。再読み込み後に例外を再現してください/)
      .waitFor();
    await openException.waitFor({ state: "hidden" });
    await Promise.all([
      a.waitForEvent("domcontentloaded"),
      tools.getByRole("button", { name: "再読み込み" }).press("Enter"),
    ]);
    await openException.waitFor({ state: "hidden" });
    await a
      .getByRole("button", { name: "例外を発生させる", exact: true })
      .click();
    await tools.getByText(/JavaScript 例外 3 件/).waitFor();
    await openException.press("Enter");
    await expectExceptionLine();

    await a.getByRole("button", { name: "スクリプト URL を偽装する" }).click();
    await tools.getByText(/JavaScript 例外 4 件/).waitFor();
    await openException.waitFor({ state: "hidden" });
    await tools.getByText("この例外のソースの位置を特定できません。").waitFor();

    await a
      .getByRole("button", {
        name: "JavaScript の例外を発生させる",
        exact: true,
      })
      .click();
    await tools.getByText(/JavaScript 例外 5 件/).waitFor();
    await openException.press("Enter");
    await expectExceptionLine("fixture JavaScript exception");

    await a
      .getByRole("button", { name: "単純な JavaScript の例外を発生させる" })
      .click();
    await tools.getByText(/JavaScript 例外 6 件/).waitFor();
    await openException.press("Enter");
    await expectExceptionLine("fixture simple exception");

    for (const [language, count] of [
      ["TypeScript", 7],
      ["JavaScript", 8],
    ]) {
      await a
        .getByRole("button", {
          name: `Vite 環境変数を読む ${language} の例外を発生させる`,
        })
        .click();
      await tools
        .getByText(new RegExp(`JavaScript 例外 ${count} 件`))
        .waitFor();
      await tools
        .getByText("この例外のソースの位置を特定できません。")
        .waitFor();
      await openException.waitFor({ state: "hidden" });
    }

    const editableA = a.getByRole("textbox", { name: "確認用フォーム" });
    await editableA.click();
    await editableA.fill("編集中");
    await page.getByRole("button", { name: "ファイル", exact: true }).click();
    await page.getByTitle("index.html", { exact: true }).click();
    await page.locator('.grove-code .gc-host[aria-busy="false"]').waitFor();
    await page.locator(".grove-code .view-lines .view-line").first().click();
    await page.keyboard.press("Control+a");
    await page.keyboard.insertText(
      indexHtml.replace(pageTitle, "Vite file saved"),
    );
    await page.keyboard.press("Control+s");
    await page
      .locator(".gc-bar")
      .getByText(/保存済み/)
      .waitFor();
    assert.match(
      readFileSync(join(cwdA, "index.html"), "utf8"),
      /Vite file saved/,
    );
    await tools.getByRole("button", { name: "再読み込み" }).press("Enter");
    await a.getByRole("heading", { name: "Vite file saved" }).waitFor();
    await a.getByRole("link", { name: "HTTP 503 のページを開く" }).click();
    await tools.getByText(/ページを読み込めませんでした/).waitFor();
    await tools.getByRole("button", { name: "再読み込み" }).press("Enter");
    await a.getByRole("heading", { name: "Vite file saved" }).waitFor();

    await select("B");
    await toggle.press("Enter");
    await reviewLaunch.press("Enter");
    const b = await startPreview();
    await b.getByRole("heading", { name: "Vite B fixture" }).waitFor();
    const bUrl = new URL(b.url());
    assert.notEqual(aUrl.port, bUrl.port);
    assert.equal(await b.evaluate(() => document.cookie), "");
    assert.equal(
      await a.evaluate(
        async (url) =>
          fetch(url).then(
            () => true,
            () => false,
          ),
        bUrl.href,
      ),
      false,
    );
    await tools.getByText(/JavaScript 例外 0 件 · HTTP エラー 0 件/).waitFor();
    assert.equal(await openException.count(), 0);
    assert.equal(
      await b.evaluate(async () => (await fetch("/__open-in-editor")).status),
      403,
    );
    await tools
      .getByText(/JavaScript 例外 0 件 · HTTP エラー 1 件 \(403\)/)
      .waitFor();

    await select("A");
    await toggle.press("Enter");
    const aClosed = a.waitForEvent("close");
    await tools
      .getByRole("button", { name: "停止", exact: true })
      .press("Enter");
    await aClosed;
    await reviewLaunch.waitFor();
    let occupied = 0;
    const replacement = createServer((_request, response) => {
      occupied++;
      response.end("A の後に起動したサーバー");
    });
    replacement.on("upgrade", (_request, socket) => {
      occupied++;
      socket.destroy();
    });
    replacement.listen(Number(aUrl.port), "127.0.0.1");
    await once(replacement, "listening");
    try {
      assert.equal(
        await b.evaluate(
          async (url) =>
            fetch(url).then(
              () => true,
              () => false,
            ),
          aUrl.href,
        ),
        false,
      );
      assert.equal(
        await b.evaluate(
          (url) =>
            new Promise((resolve, reject) => {
              const socket = new WebSocket(url, "vite-hmr");
              const timeout = window.setTimeout(() => {
                socket.close();
                reject(Error("WebSocket の結果を取得できません。"));
              }, 4_000);
              socket.addEventListener(
                "error",
                () => {
                  window.clearTimeout(timeout);
                  resolve(false);
                },
                { once: true },
              );
              socket.addEventListener(
                "open",
                () => {
                  window.clearTimeout(timeout);
                  socket.close();
                  resolve(true);
                },
                { once: true },
              );
            }),
          aUrl.href.replace(/^http:/, "ws:"),
        ),
        false,
      );
      assert.equal(occupied, 0);
      await b.getByRole("heading", { name: "Vite B fixture" }).waitFor();
    } finally {
      await new Promise<void>((resolve) => replacement.close(() => resolve()));
    }

    await reviewLaunch.press("Enter");
    const reopened = await startPreview();
    await reopened.getByRole("heading", { name: "Vite file saved" }).waitFor();
    assert.equal(await reopened.evaluate(() => document.cookie), "");
    const editableReopened = reopened.getByRole("textbox", {
      name: "確認用フォーム",
    });
    await editableReopened.click();
    await editableReopened.fill("編集中");
    const reopenedClosed = reopened.waitForEvent("close");
    await app.evaluate(({ BrowserWindow }, url) => {
      const window = BrowserWindow.getAllWindows().find(
        (window) => window.webContents.getURL() === url,
      );
      if (!window) throw Error("Vite のプレビューウィンドウがありません。");
      window.close();
    }, reopened.url());
    await reopenedClosed;
    await reviewLaunch.waitFor();

    await select("B");
    await toggle.press("Enter");
    const bClosed = b.waitForEvent("close");
    await tools
      .getByRole("button", { name: "停止", exact: true })
      .press("Enter");
    await bClosed;
    await reviewLaunch.waitFor();

    if (screenshot) {
      await page.evaluate(() => localStorage.setItem("grove.locale", "en"));
      await page.reload();
      await page.setViewportSize({ width: 840, height: 660 });
      await page
        .getByRole("region", { name: "Session list" })
        .getByRole("button", { name: /^Vite A/ })
        .click();
      await page
        .getByRole("button", { name: "Vite preview", exact: true })
        .press("Enter");
      const englishTools = page.getByRole("region", { name: "Vite preview" });
      await englishTools
        .getByRole("button", { name: "Review launch" })
        .press("Enter");
      const englishApproval = page.getByRole("dialog", {
        name: "Review Vite launch",
      });
      await englishApproval.waitFor();
      await page.screenshot({ path: `${screenshot}-en-approval.png` });
      const [englishPreview] = await Promise.all([
        app.waitForEvent("window", { timeout: 8_000 }),
        englishApproval
          .getByRole("button", { name: "Launch", exact: true })
          .press("Enter"),
      ]);
      await englishPreview.waitForURL((url) => url.protocol === "http:");
      await englishPreview.waitForLoadState("domcontentloaded");
      await englishPreview
        .getByRole("button", { name: "例外を発生させる", exact: true })
        .click();
      await englishTools
        .getByRole("button", { name: "Open exception source" })
        .press("Enter");
      await expectExceptionLine();
      await page.screenshot({ path: `${screenshot}-en-source.png` });
      shutdownEndpoint = new URL(englishPreview.url());
    } else {
      await select("A");
      await toggle.press("Enter");
      await reviewLaunch.press("Enter");
      const running = await startPreview();
      await running.getByRole("heading", { name: "Vite file saved" }).waitFor();
      shutdownEndpoint = new URL(running.url());
    }
    await app.evaluate(({ dialog }, marker) => {
      const show = dialog.showMessageBoxSync.bind(dialog);
      dialog.showMessageBoxSync = (
        windowOrOptions: BaseWindow | MessageBoxSyncOptions,
        options?: MessageBoxSyncOptions,
      ) => {
        const prompt =
          options ??
          ("message" in windowOrOptions ? windowOrOptions : undefined);
        if (
          prompt?.message === "実行中のタスクを中断して終了しますか？" ||
          prompt?.message === "Stop running tasks and quit?"
        ) {
          process
            .getBuiltinModule("node:fs")
            ?.writeFileSync(marker, "confirmed");
          return 1;
        }
        if ("message" in windowOrOptions) return show(windowOrOptions);
        if (options) return show(windowOrOptions, options);
        return 0;
      };
    }, quitConfirmation);
    assert(
      returnedFocus,
      "起動確認を取り消した後、起動を確認ボタンにフォーカスが戻りません。",
    );
    completed = true;
  } catch (error) {
    if (screenshot)
      await app
        .windows()[0]
        ?.screenshot({ path: `${screenshot}-failed.png`, timeout: 2000 })
        .catch(() => undefined);
    throw error;
  } finally {
    if (!completed) await killFixture();
    let quitDeadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        app.close(),
        new Promise<never>((_resolve, reject) => {
          quitDeadline = setTimeout(
            () => reject(Error("試験用 Electron の終了を確認できません。")),
            TEST_APP_QUIT_TIMEOUT_MS,
          );
        }),
      ]);
    } catch (error) {
      await killFixture();
      closeError = error;
    } finally {
      clearTimeout(quitDeadline);
    }
  }
  if (closeError) throw closeError;
  assert(shutdownEndpoint);
  assert.equal(readFileSync(quitConfirmation, "utf8"), "confirmed");
  const afterQuit = createServer();
  const boundAfterQuit = once(afterQuit, "listening", {
    signal: AbortSignal.timeout(4_000),
  });
  afterQuit.listen(Number(shutdownEndpoint.port), shutdownEndpoint.hostname);
  await boundAfterQuit;
  await new Promise<void>((resolve) => afterQuit.close(() => resolve()));
  logger.info(
    "Electron でViteプレビューの明示承認、例外の元位置、HTTPエラー、並行起動、終了確認とポート解放を確認した",
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
