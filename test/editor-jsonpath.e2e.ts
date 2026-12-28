import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = await mkdtemp(join(tmpdir(), "grove-editor-jsonpath-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const service = new Service(join(scratch, "profile.sqlite"), () => {});
const browser = await launchChromium();
const file = "orders.json";
const screenshots = process.env.GROVE_JSON_PATH_SCREENSHOTS;
const saved = [
  "{",
  '  "orders": [',
  '    {"id": "other", "state": "complete"},',
  '    {"id": "saved", "state": "pending"}',
  "  ]",
  "}",
  "",
].join("\n");

try {
  const repository = join(scratch, "repo");
  await mkdir(repository);
  await writeFile(join(repository, file), saved);
  const nextJson = JSON.stringify({
    id: "next file",
    padding: "x".repeat(12_000),
    target: "next scope",
  });
  await writeFile(join(repository, "next.json"), nextJson);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repository, "注文の JSON を調べる");

  const errors: string[] = [];

  async function openOrders(
    locale: "ja" | "en",
    width: number,
    expireReply = false,
  ) {
    const page = await browser.newPage({ viewport: { width, height: 780 } });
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
      ({ id, file, locale }) => {
        localStorage.setItem("grove.locale", locale);
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify(file));
        window.grove = { invoke: window.invoke, on: () => () => {} };
      },
      { id: session.id, file, locale },
    );
    if (expireReply) {
      await page.addInitScript(() => {
        window.Worker = class extends Worker {
          constructor(url: URL | string, options?: WorkerOptions) {
            super(url, options);
            if (!String(url).includes("/jsonPath.worker-")) return;
            this.addEventListener(
              "message",
              () => {
                const now = performance.now.bind(performance);
                Object.defineProperty(performance, "now", {
                  value: () => now() + 2_001,
                });
                document.documentElement.dataset.jsonPathReply = "received";
              },
              { once: true },
            );
          }
        };
      });
    }
    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    return page;
  }

  const page = await openOrders("ja", 1280);
  const editor = page.locator('.gc-file-host[aria-busy="false"]');
  await editor.locator(".view-line").nth(3).click();
  await page.keyboard.press("End");
  const valueLine = saved.split("\n")[3];
  for (
    let offset = valueLine.length;
    offset > valueLine.indexOf("saved");
    offset--
  )
    await page.keyboard.press("ArrowLeft");
  for (const _ of "saved") await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.insertText("draft");
  await editor.getByText(/"draft"/).waitFor();

  await page.getByRole("button", { name: "JSONPath", exact: true }).click();
  const panel = page.getByRole("region", { name: "JSONPath", exact: true });
  const expression = panel.getByRole("textbox", { name: "JSONPath の式" });
  assert(
    await expression.evaluate((input) => input === document.activeElement),
  );
  await expression.fill("$.orders[?@.state == 'pending'].id");
  await expression.press("Enter");
  await panel
    .getByText("1 件", { exact: true })
    .waitFor()
    .catch(async (error) => {
      throw new Error(await panel.innerText(), { cause: error });
    });
  await panel.getByText("$['orders'][1]['id']", { exact: true }).waitFor();
  const result = panel.getByRole("button", { name: /4 行・12 列/ });
  if (screenshots) await page.screenshot({ path: `${screenshots}-ja.png` });
  await result.focus();
  await result.press("Enter");
  assert(
    await editor.evaluate((host) => host.contains(document.activeElement)),
    "結果を選ぶとエディターへフォーカスが戻る",
  );
  await page.keyboard.press("ArrowRight");
  await page.keyboard.insertText("updated-");
  await editor.getByText(/updated-draft/).waitFor();
  await panel
    .getByRole("alert")
    .getByText("JSON が更新されました。もう一度実行してください。")
    .waitFor();
  assert.equal(await result.count(), 0);
  await expression.press("Enter");
  await panel.getByText('"updated-draft"', { exact: true }).waitFor();
  await expression.fill("$.missing");
  await expression.press("Enter");
  await panel.getByText("0 件", { exact: true }).waitFor();
  await expression.fill("$.orders[");
  await expression.press("Enter");
  await panel
    .getByRole("alert")
    .getByText(
      "JSONPath の式を解釈できません。RFC 9535 の構文を確認してください。",
    )
    .waitFor();
  await expression.evaluate((input) => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        isComposing: true,
        bubbles: true,
      }),
    );
  });
  assert(await panel.isVisible());
  await expression.press("Escape");
  await panel.waitFor({ state: "hidden" });
  assert(
    await editor.evaluate((host) => host.contains(document.activeElement)),
  );
  assert.equal(await readFile(join(session.cwd, file), "utf8"), saved);
  await page.close();

  const english = await openOrders("en", 820);
  await english.getByRole("button", { name: "JSONPath", exact: true }).click();
  const englishPanel = english.getByRole("region", {
    name: "JSONPath",
    exact: true,
  });
  const englishExpression = englishPanel.getByRole("textbox", {
    name: "JSONPath expression",
  });
  await englishExpression.fill("$.orders[1].id");
  await englishExpression.press("Enter");
  await englishPanel.getByText("1 result", { exact: true }).waitFor();
  const englishValue = englishPanel.getByText('"saved"', { exact: true });
  await englishValue.waitFor();
  assert(
    await englishValue.evaluate((value) => {
      const panel = value.closest('section[aria-label="JSONPath"]');
      if (!panel) return false;
      const bounds = value.getBoundingClientRect();
      const panelBounds = panel.getBoundingClientRect();
      return (
        bounds.bottom <= panelBounds.bottom && bounds.right <= panelBounds.right
      );
    }),
    "狭いエディターでも結果の値を読める",
  );
  if (screenshots)
    await english.screenshot({ path: `${screenshots}-en-narrow.png` });

  await english.keyboard.press("Shift");
  await english.keyboard.press("Shift");
  await english.getByTestId("search").fill("next.json");
  await english
    .locator(".palette .selected")
    .filter({ hasText: "next.json" })
    .waitFor();
  await english.keyboard.press("Enter");
  await englishPanel.waitFor({ state: "hidden" });
  await english
    .locator(".gc-file-host")
    .getByText(/next\sfile/)
    .waitFor();
  await english.getByRole("button", { name: "JSONPath", exact: true }).click();
  assert.equal(await englishExpression.inputValue(), "");
  await englishExpression.fill("$.target");
  await englishExpression.press("Enter");
  const hiddenColumn = nextJson.indexOf('"next scope"') + 1;
  await englishPanel
    .getByRole("button", { name: new RegExp(`Line 1, column ${hiddenColumn}`) })
    .click();
  const excerpt = english.getByRole("status").filter({
    hasText: "Location beyond the editor’s rendered text",
  });
  await excerpt.waitFor();
  assert(
    await excerpt.locator("mark").evaluate((mark) => {
      const viewport = mark.closest("code");
      if (!viewport) return false;
      const bounds = mark.getBoundingClientRect();
      const viewportBounds = viewport.getBoundingClientRect();
      const excerptBounds = viewport.closest("output")?.getBoundingClientRect();
      return (
        mark.textContent === '"' &&
        !!excerptBounds &&
        bounds.top >= viewportBounds.top &&
        bounds.bottom <= viewportBounds.bottom &&
        bounds.bottom <= excerptBounds.bottom
      );
    }),
    "狭いエディターで抜粋の最初の表示に移動先が収まる",
  );
  if (screenshots)
    await english.screenshot({ path: `${screenshots}-en-long-location.png` });
  await english.close();

  const expired = await openOrders("en", 820, true);
  await expired.getByRole("button", { name: "JSONPath", exact: true }).click();
  const expiredPanel = expired.getByRole("region", {
    name: "JSONPath",
    exact: true,
  });
  const expiredExpression = expiredPanel.getByRole("textbox", {
    name: "JSONPath expression",
  });
  await expiredExpression.fill("$.orders[1].id");
  await expiredExpression.press("Enter");
  await expiredPanel
    .getByRole("alert")
    .getByText("Evaluation timed out. Refine the expression and try again.")
    .waitFor();
  assert.equal(
    await expired.locator("html").getAttribute("data-json-path-reply"),
    "received",
  );
  assert.equal(await expiredPanel.getByRole("listitem").count(), 0);
  assert.deepEqual(errors, []);
} catch (error) {
  const page = browser.contexts().at(-1)?.pages().at(-1);
  if (screenshots && page)
    await page
      .screenshot({ path: `${screenshots}-failure.png` })
      .catch(() => {});
  throw error;
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  await rm(scratch, { recursive: true, force: true });
}
