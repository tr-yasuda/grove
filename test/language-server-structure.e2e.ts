import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = await mkdtemp(join(tmpdir(), "grove-lsp-structure-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repo = join(scratch, "repo");
const service = new Service(join(scratch, "profile.sqlite"), () => {});
let browser: Browser | undefined;
const path = "wallet.go";
const jsxFile = "Wallet.tsx";
const source =
  "package wallet\n\ntype Wallet struct {\n\tBalance int\n\tTotal int\n}\nfunc run() {}\n";
const server = fileURLToPath(
  new URL("./fixtures/documentSymbolServer.ts", import.meta.url),
);
const pendingReply = deferred<void>();
const releaseReply = deferred<void>();
let receivedSymbols = 0;

try {
  browser = await launchChromium();
  await mkdir(repo);
  await writeFile(join(repo, path), source);
  await writeFile(
    join(repo, jsxFile),
    "export function Wallet() { return <strong />; }\n",
  );
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repo, "言語サーバーで宣言を探す");
  const page = await browser.newPage({
    viewport: { width: 1400, height: 820 },
  });
  page.setDefaultTimeout(8_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.exposeFunction(
    "invoke",
    async (key: string, ...args: unknown[]) => {
      const result = await dispatchDesktopRequest(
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
        key,
        args,
      );
      if (key === "languageServerDocumentSymbols" && ++receivedSymbols === 1) {
        pendingReply.resolve();
        await releaseReply.promise;
      }
      return result;
    },
  );
  await page.addInitScript(
    ({ id, path }) => {
      localStorage.setItem("grove.locale", "ja");
      localStorage.setItem("current", JSON.stringify(id));
      localStorage.setItem("editing", "true");
      localStorage.setItem("selected", JSON.stringify(path));
      let requests = 0;
      window.grove = {
        async invoke(key, ...args) {
          const first =
            key === "languageServerDocumentSymbols" && ++requests === 1;
          const result = await window.invoke(key, ...args);
          if (first)
            requestAnimationFrame(() => {
              document.documentElement.dataset.staleSymbolsDelivered = "true";
            });
          return result;
        },
        on: () => () => {},
      };
    },
    { id: session.id, path },
  );
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
  const editor = page.locator('.gc-file-host[aria-busy="false"]');
  await editor.waitFor();
  const toggle = page.getByRole("button", { name: "構造ツリー", exact: true });
  assert.equal(await toggle.count(), 0);
  const firstLine = editor.locator(".view-line").first();
  await firstLine.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" // 接続前の編集");
  const showLanguageServer = page.getByRole("button", {
    name: "言語サーバー",
    exact: true,
  });
  await showLanguageServer.click();
  const serverPanel = page.getByRole("region", {
    name: "言語サーバー",
    exact: true,
  });

  async function connect(
    args: string[],
    document?: { language: string; suffix: string },
  ) {
    await serverPanel
      .getByRole("button", { name: "言語サーバーを設定" })
      .click();
    const config = page.getByRole("dialog", { name: "言語サーバーを設定" });
    await config
      .getByRole("textbox", { name: "実行ファイルの絶対パス" })
      .fill(process.execPath);
    await config
      .getByRole("textbox", { name: "引数（JSON 文字列の配列）" })
      .fill(JSON.stringify(args));
    if (document) {
      await config
        .getByRole("textbox", { name: "LSP 言語 ID" })
        .fill(document.language);
      await config
        .getByRole("textbox", { name: "ファイル名の末尾" })
        .fill(document.suffix);
    }
    await config.getByRole("button", { name: "実行内容を確認" }).click();
    await page.getByRole("button", { name: "標準入出力で起動" }).click();
    await serverPanel.getByText("接続済み", { exact: true }).waitFor();
  }

  async function disconnect() {
    await serverPanel
      .getByRole("button", { name: "言語サーバーを停止" })
      .click();
    await serverPanel.getByText("未接続", { exact: true }).waitFor();
  }

  await connect([server, "unsupported"]);
  assert.equal(await toggle.count(), 0);
  await disconnect();
  await connect([server]);
  assert.match((await firstLine.textContent()) ?? "", /接続前の編集/);
  await firstLine.click();
  await page.keyboard.press("Control+z");
  await firstLine.filter({ hasNotText: "接続前の編集" }).waitFor();
  await toggle.click();
  const structure = page.getByRole("region", {
    name: "構造ツリー",
    exact: true,
  });
  const tree = structure.getByRole("tree");
  await structure.getByText("宣言を読み込み中…", { exact: true }).waitFor();
  await Promise.race([
    pendingReply.promise,
    page
      .waitForFunction(
        () => !document.querySelector('[role="tree"][aria-busy="true"]'),
      )
      .then(() => {
        throw Error("保留した構造の応答を待たずに読み込みが終了しました。");
      }),
  ]);
  await editor.locator(".view-line").first().click();
  await page.keyboard.press("Control+Home");
  for (let line = 0; line < 3; line++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  for (const _ of "Balance") await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.insertText("Updated");
  const updated = tree.getByRole("treeitem", { name: "Updated", exact: true });
  await updated.waitFor();
  releaseReply.resolve();
  await page.waitForFunction(
    () => document.documentElement.dataset.staleSymbolsDelivered === "true",
  );
  assert.deepEqual(await tree.getByRole("treeitem").allTextContents(), [
    "Wallet",
    "Updated",
    "Total",
    "run",
  ]);
  assert.equal(await updated.getAttribute("aria-level"), "2");
  await updated.click();
  await page.keyboard.insertText("checked_");
  await editor
    .locator(".view-line")
    .filter({ hasText: "checked_Updated int" })
    .waitFor();
  assert.equal(await readFile(join(session.cwd, path), "utf8"), source);
  await structure
    .getByText("構造を取得できません。", { exact: true })
    .waitFor();
  assert.equal(await tree.getByRole("treeitem").count(), 0);
  await structure.getByRole("button", { name: "再試行", exact: true }).click();
  await tree
    .getByRole("treeitem", { name: "checked_Updated", exact: true })
    .waitFor();
  await structure.getByRole("searchbox").focus();
  const connection = service.api.languageServerStatus(session.id);
  assert(connection && connection.state === "connected");
  await service.api.languageServerStop(session.id, connection.id);
  await structure.waitFor({ state: "hidden" });
  assert(
    await editor.evaluate((host) => host.contains(document.activeElement)),
  );
  await editor
    .locator(".view-line")
    .filter({ hasText: "checked_Updated int" })
    .waitFor();
  assert(receivedSymbols >= 2);
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByTitle(jsxFile, { exact: true }).click();
  await editor.locator(".view-line").filter({ hasText: "<strong" }).waitFor();
  if ((await showLanguageServer.getAttribute("aria-expanded")) === "false")
    await showLanguageServer.click();
  const before = receivedSymbols;
  await connect([server], { language: "typescript", suffix: ".tsx" });
  if ((await toggle.getAttribute("aria-expanded")) === "false")
    await toggle.click();
  const tag = tree.getByRole("treeitem", { name: "<strong>", exact: true });
  await tag.click();
  await tag.and(tree.locator('[aria-current="location"]')).waitFor();
  await disconnect();
  await tag.waitFor();
  assert.equal(receivedSymbols, before);
  assert.deepEqual(errors, []);
} finally {
  releaseReply.resolve();
  await browser?.close();
  await service.shutdown();
  service.store.db.close();
  await rm(scratch, { recursive: true, force: true });
}
