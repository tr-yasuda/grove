import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Browser } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = await mkdtemp(join(tmpdir(), "grove-thymeleaf-fragment-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repository = join(scratch, "repo");
const service = new Service(join(scratch, "profile.sqlite"), () => {});
const templateRoot = "store/src/main/resources/templates";
const sourcePath = `${templateRoot}/order/details.html`;
const fragmentPath = `${templateRoot}/shared/header.html`;
const expression =
  "  <header th:replace=\"~{shared/header :: siteNav('orders')}\"></header>";
const footerExpression =
  '  <footer th:replace="~{shared/header :: footerNav}"></footer>';
const source = `<!DOCTYPE html>\n<body>\n${expression}\n${footerExpression}\n</body>\n`;
const fragment = `<!DOCTYPE html>\n<body>\n  <section\n    th:fragment="siteNav(active)">注文メニュー</section>\n  <footer th:fragment="footerNav">フッターメニュー</footer>\n</body>\n`;
let browser: Browser | undefined;

try {
  for (const [path, text] of [
    [sourcePath, source],
    [fragmentPath, fragment],
    [
      "other/src/main/resources/templates/shared/header.html",
      fragment.replace("注文メニュー", "別モジュール"),
    ],
  ]) {
    await mkdir(dirname(join(repository, path)), { recursive: true });
    await writeFile(join(repository, path), text);
  }
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(
    repository,
    "注文テンプレートを編集",
  );
  browser = await launchChromium();
  const page = await browser.newPage({
    viewport: { width: 1360, height: 850 },
  });
  page.setDefaultTimeout(4_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let expireNextSearch = false;
  await page.exposeFunction("invoke", (method: string, ...args: unknown[]) => {
    if (method === "thymeleafFragment" && expireNextSearch) {
      expireNextSearch = false;
      return { kind: "timeout" };
    }
    return dispatchDesktopRequest(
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
      method,
      args,
    );
  });
  await page.addInitScript(
    ({ id, sourcePath }) => {
      localStorage.setItem("current", JSON.stringify(id));
      localStorage.setItem("editing", "true");
      localStorage.setItem("selected", JSON.stringify(sourcePath));
      window.grove = { invoke: window.invoke, on: () => () => {} };
    },
    { id: session.id, sourcePath },
  );
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
  const editor = page.locator('.gc-file-host[aria-busy="false"]');
  const usage = editor.locator(".view-line").filter({ hasText: "siteNav" });
  async function placeCursor(
    referenceLine = usage,
    referenceExpression = expression,
  ) {
    await referenceLine.click();
    await page.keyboard.press("Home");
    for (
      let column = 0;
      column < referenceExpression.indexOf("shared/header") - 2;
      column++
    ) {
      await page.keyboard.press("ArrowRight");
    }
  }
  await placeCursor();
  const search = page.getByRole("button", {
    name: "Thymeleaf フラグメントを探す",
    exact: true,
  });
  const screenshots = process.env.GROVE_THYMELEAF_SCREENSHOTS;
  expireNextSearch = true;
  await search.click();
  const panel = page.getByRole("region", {
    name: "Thymeleaf フラグメントを探す",
  });
  const target = (line: number) =>
    panel.getByRole("button", {
      name: `宣言を開く siteNav ${fragmentPath}:${line}:5`,
    });
  const timeout = panel.getByRole("alert");
  await timeout.waitFor();
  assert.equal(
    await timeout.textContent(),
    "フラグメントの検索が制限時間を超えました。",
  );
  const retry = panel.getByRole("button", { name: "再試行", exact: true });
  assert.equal(
    await retry.evaluate((button) => document.activeElement === button),
    true,
  );
  if (screenshots)
    await page.screenshot({ path: `${screenshots}-timeout-ja.png` });
  await page.keyboard.press("Enter");
  await target(4).waitFor();
  assert.equal(
    await target(4).evaluate(
      (candidate) => document.activeElement === candidate,
    ),
    true,
  );
  await page.keyboard.press("Tab");
  assert.equal(
    await panel
      .getByRole("button", { name: "閉じる" })
      .evaluate((button) => document.activeElement === button),
    true,
  );
  await page.keyboard.press("Shift+Tab");
  assert.equal(
    await target(4).evaluate(
      (candidate) => document.activeElement === candidate,
    ),
    true,
  );
  if (screenshots) await page.screenshot({ path: `${screenshots}-ja.png` });
  const checkout = service.store.get(session.id).cwd;
  await writeFile(join(checkout, fragmentPath), `\n${fragment}`);
  await page.keyboard.press("Enter");
  await panel.getByRole("alert").waitFor();
  await usage.waitFor();
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  await editor.locator(".monaco-editor.focused").waitFor();

  await search.click();
  await target(5).waitFor();
  await writeFile(
    join(checkout, sourcePath),
    source.replace("orders", "changed"),
  );
  await target(5).click();
  await panel.getByRole("alert").waitFor();
  await usage.waitFor();
  await writeFile(join(checkout, sourcePath), source);
  await page.keyboard.press("Escape");
  await editor.locator(".monaco-editor.focused").waitFor();
  await page.keyboard.insertText("手元の編集");
  await editor
    .locator(".view-line")
    .filter({ hasText: "手元の編集" })
    .waitFor();
  assert.equal(await search.isDisabled(), true);
  assert.equal(await readFile(join(checkout, sourcePath), "utf8"), source);
  await page.keyboard.press("Control+z");
  await search.click();
  await target(5).waitFor();
  assert.equal(
    await target(5).evaluate(
      (candidate) => document.activeElement === candidate,
    ),
    true,
  );
  await page.keyboard.press("Enter");
  const declaration = editor
    .locator(".view-line")
    .filter({ hasText: "注文メニュー" });
  await declaration.waitFor();
  await editor.locator(".monaco-editor.focused").waitFor();
  await page.keyboard.insertText("<!--位置-->");
  await declaration.filter({ hasText: "<!--位置-->" }).waitFor();
  assert.match(await declaration.innerText(), /<!--位置-->th:fragment/);
  await page.keyboard.press("Control+z");
  if (screenshots) await page.screenshot({ path: `${screenshots}-opened.png` });

  await page.setViewportSize({ width: 920, height: 800 });
  await page.evaluate(() => localStorage.setItem("grove.locale", "en"));
  await page.reload();
  await placeCursor();
  const english = page.getByRole("button", {
    name: "Find Thymeleaf fragment",
    exact: true,
  });
  expireNextSearch = true;
  await english.click();
  const englishPanel = page.getByRole("region", {
    name: "Find Thymeleaf fragment",
  });
  const englishTimeout = englishPanel.getByRole("alert");
  await englishTimeout.waitFor();
  assert.equal(
    await englishTimeout.textContent(),
    "The fragment search timed out.",
  );
  if (screenshots)
    await page.screenshot({ path: `${screenshots}-timeout-en.png` });
  await placeCursor(
    editor.locator(".view-line").filter({ hasText: "footerNav" }),
    footerExpression,
  );
  await englishPanel
    .getByRole("button", { name: "Retry", exact: true })
    .click();
  const englishTarget = englishPanel.getByRole("button", {
    name: `Open declaration siteNav ${fragmentPath}:5:5`,
  });
  await englishTarget.waitFor();
  assert.equal(
    await englishTarget.evaluate((button) => {
      const bounds = button.getBoundingClientRect();
      const content = document.createRange();
      content.selectNodeContents(button);
      return [...content.getClientRects()].every(
        (line) => line.right <= bounds.right + 1,
      );
    }),
    true,
    "狭い画面でもパスと行・列が候補の内側に収まる",
  );
  if (screenshots) await page.screenshot({ path: `${screenshots}-en.png` });
  await page.keyboard.press("Escape");
  await englishPanel.waitFor({ state: "hidden" });
  await editor.locator(".monaco-editor.focused").waitFor();
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await service.shutdown();
  await rm(scratch, { recursive: true, force: true });
}
