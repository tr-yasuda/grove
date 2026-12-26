import { launchChromium } from "./chromium.ts";
import assert from "node:assert/strict";
function abortNextPluginWrite() {
  const original = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (
    ...args: Parameters<typeof original>
  ) {
    if (this.transaction.db.name === "grove-plugins") {
      IDBObjectStore.prototype.put = original;
      this.transaction.abort();
      throw new DOMException("Storage full", "QuotaExceededError");
    }
    return original.apply(this, args);
  };
}
const browser = await launchChromium();
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  page.setDefaultTimeout(3500);
  await page.addInitScript(() => {
    window.grove = { invoke: async () => [], on: () => () => {} };
  });

  await page.goto(new URL("../dist/index.html", import.meta.url).href);
  const key = (key: string) => page.keyboard.press(key);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page.getByTestId("repo").waitFor();
  await key("Escape");
  await button("プラグイン").click();
  const plugin = {
    api: 1,
    id: "example.echo",
    version: "1.0.0",
    name: "Echo",
    description: "独自処理",
    settings: [{ id: "prefix", title: "旧設定", initial: "初期値" }],
    permissions: [],
    commands: [{ id: "hello", title: "挨拶する" }],
    source:
      'postMessage("other"); function activate(input){ return "こんにちは " + input.command }',
  };
  const selectPackage = (data: unknown) =>
    page.getByLabel("ディスクからインストール").setInputFiles({
      name: "echo.grove",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(data)),
    });
  await selectPackage({ ...plugin, source: "postMessage('ok')" });
  await button("インストール").click();
  await page.getByRole("alert").filter({ hasText: "起動を確認" }).waitFor();
  await button("キャンセル").click();
  await selectPackage(plugin);
  await button("インストール").click();
  await page.getByLabel("旧設定").fill("利用者の値");
  await button("設定を保存").click();
  await page
    .getByRole("button", { name: "Marketplace", disabled: false })
    .waitFor();
  await key("Escape");
  async function runEcho() {
    await key("Control+Shift+p");
    await page.keyboard.type("Echo");
    await page.getByText(/挨拶する/).waitFor();
    await key("Enter");
  }
  await runEcho();
  assert.equal(
    await page
      .getByRole("status")
      .filter({ hasText: "こんにちは" })
      .innerText(),
    "こんにちは hello",
  );
  await key("Escape");
  await button("プラグイン").click();
  await selectPackage({
    ...plugin,
    version: "2.0.0",
    settings: [{ id: "suffix", title: "新設定", initial: "初期値" }],
    permissions: ["document"],
    source: 'function activate(input){return "新版:"+typeof input.changes}',
  });
  await page.getByText(/追加 プレビューした文書の全文/).waitFor();
  await button("更新").click();
  await page.getByLabel("新設定").fill("新版の値");
  await button("設定を保存").click();
  await page
    .getByRole("button", { name: "Marketplace", disabled: false })
    .waitFor();
  await key("Escape");
  await runEcho();
  await page.getByText("新版:undefined").waitFor();
  await key("Escape");
  await button("プラグイン").click();
  await button("インストール済み").click();
  await page.getByLabel("新設定").fill("入力途中");
  await button("1.0.0 に戻す").click();
  await button("キャンセル").click();
  assert.equal(await page.getByLabel("新設定").inputValue(), "入力途中");
  assert.ok(
    await button("1.0.0 に戻す").evaluate(
      (el) => document.activeElement === el,
    ),
  );
  await button("1.0.0 に戻す").click();
  await button("切り戻す").click();
  assert.equal(await page.getByLabel("旧設定").inputValue(), "利用者の値");
  await key("Escape");
  await runEcho();
  await page.getByText("こんにちは hello").waitFor();
  await key("Escape");
  await button("プラグイン").click();
  await button("Marketplace").click();
  await page.getByText("配布元を変更").click();
  const catalog = [
    {
      ...plugin,
      id: "external.catalog",
      name: "Catalog",
      commands: [{ id: "hello", title: "外部コマンド" }],
    },
  ];
  await button("詳細").focus();
  await page.keyboard.down("Enter");
  await button("インストール").waitFor();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await button("キャンセル").click();
  assert.ok(
    await button("詳細").evaluate((el) => document.activeElement === el),
  );
  await page.getByLabel("カタログを開く").setInputFiles({
    name: "large.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify(
        Array.from({ length: 1000 }, (_, i) => ({
          ...plugin,
          id: "external.p" + i,
        })),
      ),
    ),
  });
  await page.getByText("large.json").waitFor();
  assert.ok((await button("詳細").count()) < 1000);
  await page.getByPlaceholder("プラグインを検索").fill("external.p999");
  await button("詳細").click();
  await page
    .getByRole("article")
    .getByText(/external.p999/)
    .waitFor();
  await button("キャンセル").click();
  await page.getByLabel("カタログを開く").setInputFiles({
    name: "catalog.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(catalog)),
  });
  await page.getByPlaceholder("プラグインを検索").fill("Catalog");
  await button("詳細").click();
  await button("インストール").click();
  await button("インストール済み").waitFor();
  await page.getByRole("heading", { name: "Catalog · 1.0.0" }).waitFor();
  assert.ok(
    await button("インストール済み").evaluate(
      (el) => document.activeElement === el,
    ),
  );
  assert.equal(
    await page.evaluate(() => localStorage.getItem("grove.plugins")),
    null,
  );
  await page.reload();
  await page.getByTestId("repo").waitFor();
  await key("Escape");
  await button("プラグイン").click();
  await page.getByText("Catalog · 1.0.0").waitFor();
  await page.getByText(/Markdown Preview/).waitFor();
  await page.evaluate(abortNextPluginWrite);
  await page
    .getByRole("article")
    .filter({ hasText: "Echo · 1.0.0" })
    .getByRole("button", { name: "全体で無効化" })
    .click();
  await page.getByRole("alert").filter({ hasText: "変更前の設定" }).waitFor();
  await key("Escape");
  await runEcho();
  await page.getByText("こんにちは hello").waitFor();
  await key("Escape");
  await button("プラグイン").click();
  await selectPackage({
    ...plugin,
    version: "3.0.0",
    source: "function activate(",
  });
  await button("更新").click();
  await page.getByRole("alert").filter({ hasText: "起動を確認" }).waitFor();
  await button("キャンセル").click();
  await page.getByText("Echo · 1.0.0").waitFor();
  await selectPackage({
    ...plugin,
    version: "3.0.0",
    source: `async function activate(input){
 let blocked=false
 try{await fetch('data:text/plain,denied')}catch{blocked=true}
 return JSON.stringify([typeof process,typeof require,typeof grove,typeof document,typeof localStorage,blocked,Object.keys(input).sort()])}`,
  });
  await button("更新").click();
  await button("インストール済み").waitFor();
  await key("Escape");
  await runEcho();
  await page
    .getByText(
      JSON.stringify([
        "undefined",
        "undefined",
        "undefined",
        "undefined",
        "undefined",
        true,
        ["command", "settings"],
      ]),
      { exact: true },
    )
    .waitFor();
  await key("Escape");
  await button("プラグイン").click();
  await selectPackage({
    ...plugin,
    version: "3.1.0",
    source: "function activate(){return 'x'.repeat(1500001)}",
  });
  await button("更新").click();
  await button("インストール済み").waitFor();
  await key("Escape");
  await runEcho();
  await page.getByText(/出力が上限を超えました/).waitFor();
  await key("Escape");
  await button("プラグイン").click();
  await selectPackage({
    ...plugin,
    version: "4.0.0",
    source: "function activate(){while(true){}}",
  });
  await button("更新").click();
  await button("インストール済み").waitFor();
  await key("Escape");
  await runEcho();
  await page.getByText(/制限時間を超えました/).waitFor({ timeout: 8000 });
  await key("Escape");
  await button("プラグイン").click();
  const echo = page.getByRole("article").filter({ hasText: "Echo · 4.0.0" });
  await echo.getByRole("button", { name: "全体で無効化" }).click();
  await echo.getByRole("button", { name: "全体で有効化" }).waitFor();
  await key("Escape");
  await key("Control+Shift+p");
  await page.getByTestId("search").fill("Echo");
  await page.locator(".palette [role=option]").waitFor({ state: "hidden" });
  await key("Escape");
  await button("プラグイン").click();
  page.once("dialog", (dialog) => dialog.accept());
  await echo.getByRole("button", { name: "アンインストール" }).click();
  await echo.waitFor({ state: "detached" });
  await page.getByText("Catalog · 1.0.0").waitFor();

  const migration = await browser.newPage();
  migration.setDefaultTimeout(5000);
  const legacy = JSON.stringify([
    {
      plugin: { ...plugin, version: "2.0.0" },
      previous: plugin,
      enabled: false,
      projects: { demo: true },
      settings: { prefix: "移行した値" },
    },
  ]);
  await migration.addInitScript((raw) => {
    window.grove = { invoke: async () => [], on: () => () => {} };
    window.grove.flushDraftStorage = async () => {
      sessionStorage.setItem(
        "flushed",
        String(localStorage.getItem("grove.plugins") === null),
      );
    };
    sessionStorage.removeItem("flushed");
    if (!sessionStorage.getItem("seeded")) {
      localStorage.setItem("grove.plugins", raw);
      sessionStorage.setItem("seeded", "1");
    }
  }, legacy);
  const abortScript = await migration.addInitScript(abortNextPluginWrite);
  await migration.goto(page.url());
  async function openManager() {
    await migration.getByTestId("repo").waitFor();
    await migration.keyboard.press("Escape");
    await migration
      .getByRole("button", { name: "プラグイン", exact: true })
      .click();
  }
  await openManager();
  await migration.getByText(/保存データを読み取れない/).waitFor();
  assert.equal(
    await migration.evaluate(() => localStorage.getItem("grove.plugins")),
    legacy,
  );
  await abortScript.dispose();
  for (let i = 0; i < 2; i++) {
    if (i === 1)
      await migration.evaluate(
        (raw) => localStorage.setItem("grove.plugins", raw),
        legacy,
      );
    await migration.reload();
    await openManager();
    await migration.getByRole("button", { name: "全体で有効化" }).waitFor();
    assert.equal(
      await migration.evaluate(() => sessionStorage.getItem("flushed")),
      "true",
    );
    await migration.getByRole("button", { name: "1.0.0 に戻す" }).waitFor();
    assert.equal(
      await migration.getByLabel("旧設定").inputValue(),
      "移行した値",
    );
    assert.equal(
      await migration.evaluate(() => localStorage.getItem("grove.plugins")),
      null,
    );
  }
} finally {
  await browser.close();
}
