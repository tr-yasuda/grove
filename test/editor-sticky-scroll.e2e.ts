import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Locator } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const directory = await mkdtemp(join(tmpdir(), "grove-sticky-scroll-"));
const repository = join(directory, "repository");
process.env.ADE_WORKTREES = join(directory, "trees");
const service = new Service(join(directory, "sessions.sqlite"), () => {});
let browser: Browser | undefined;
const screenshots = process.env.GROVE_STICKY_SCROLL_SCREENSHOTS;
const source = [
  "export class Shipment {",
  "  total() {",
  "    let result = 0;",
  ...Array.from({ length: 140 }, (_, index) => `    result += ${index};`),
  "    return result;",
  "  }",
  "}",
].join("\n");

try {
  await mkdir(repository);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  await writeFile(join(repository, "shipment.ts"), source);
  await writeFile(
    join(repository, "invoice.ts"),
    source.replace("Shipment", "Invoice").replace("total()", "amount()"),
  );
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repository, "固定行を確認する");
  await writeFile(
    join(session.cwd, "shipment.ts"),
    source.replaceAll("result +=", "result -="),
  );
  browser = await launchChromium();
  const page = await browser.newPage({
    viewport: { width: 1360, height: 900 },
  });
  page.setDefaultTimeout(8_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.exposeFunction(
    "invoke",
    (operation: string, ...args: unknown[]) => {
      assert(Object.hasOwn(service.api, operation), operation);
      const method: unknown = Reflect.get(service.api, operation);
      assert(typeof method === "function", operation);
      return Reflect.apply(method, service.api, args);
    },
  );
  await page.addInitScript(
    ({ session }) => {
      if (!localStorage.getItem("current")) {
        localStorage.setItem("current", JSON.stringify(session));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify("shipment.ts"));
      }
      window.grove = { invoke: window.invoke, on: () => () => {} };
    },
    { session: session.id },
  );
  await page.goto(new URL("../dist/index.html", import.meta.url).href);

  const host = page.locator('.gc-file-host[aria-busy="false"]');
  const stickyRows = host.locator(".sticky-widget").getByRole("listitem");
  const classRow = stickyRows.filter({ hasText: "class Shipment" });
  const methodRow = stickyRows.filter({ hasText: "total()" });
  const activeLine = host.locator(".line-numbers.active-line-number");
  const editorFocus = host.locator(".monaco-editor.focused");
  const commands = page.locator(".quick-input-widget");

  async function clickVisibleCode(target: Locator, ratioX: number) {
    await target.waitFor();
    const bounds = await target.boundingBox();
    assert(bounds);
    await page.mouse.click(
      bounds.x + bounds.width * ratioX,
      bounds.y + bounds.height / 2,
    );
  }

  async function scrollInsideClass(name: string) {
    await clickVisibleCode(host, 0.4);
    await editorFocus.waitFor();
    await page.keyboard.press("Control+Home");
    const firstLine = host
      .locator(".view-line")
      .filter({ hasText: `class ${name}` });
    await firstLine.click();
    await page.keyboard.press("PageDown");
    await page.keyboard.press("PageDown");
    await firstLine.waitFor({ state: "hidden" });
  }

  async function command(label: string) {
    await page.keyboard.press("F1");
    await commands.getByRole("textbox").fill(`>${label}`);
    await commands.getByText(label, { exact: true }).waitFor();
    await page.keyboard.press("Enter");
  }

  async function holdStickyBlur(row: Locator) {
    return row.evaluateHandle((element) => {
      const widget = element.closest(".sticky-widget");
      const overlay = widget?.parentElement;
      if (!widget || !overlay) throw Error("固定行がありません。");

      const browserWindow: Window = window;
      const browserSetTimeout = browserWindow.setTimeout;
      const listeners = new AbortController();
      const deferredBlurCallbacks: Array<() => void> = [];
      function deferBlur(
        handler: TimerHandler,
        delay?: number,
        ...args: unknown[]
      ) {
        if (typeof handler !== "function" || delay !== 0)
          return browserSetTimeout(handler, delay, ...args);
        deferredBlurCallbacks.push(() => handler(...args));
        return 0;
      }

      // Monaco 0.58 schedules focus cleanup from both widget blur listeners.
      // Delay those callbacks until the next command has had to move focus.
      for (const event of ["blur", "focusout"]) {
        overlay.addEventListener(
          event,
          () => {
            browserWindow.setTimeout = deferBlur;
          },
          { capture: true, once: true, signal: listeners.signal },
        );
        widget.addEventListener(
          event,
          () => {
            browserWindow.setTimeout = browserSetTimeout;
          },
          { capture: event === "blur", once: true, signal: listeners.signal },
        );
      }

      return {
        get pending() {
          return deferredBlurCallbacks.length;
        },
        release() {
          listeners.abort();
          browserWindow.setTimeout = browserSetTimeout;
          for (const callback of deferredBlurCallbacks.splice(0)) callback();
        },
      };
    });
  }

  await scrollInsideClass("Shipment");
  assert.equal(await stickyRows.count(), 0);
  await command("固定行を表示");
  await classRow.waitFor();
  await methodRow.waitFor();
  await methodRow.click();
  await activeLine.filter({ hasText: /^2$/ }).waitFor();
  await editorFocus.waitFor();

  await scrollInsideClass("Shipment");
  await methodRow.waitFor();
  const lineBeforeFocus = await activeLine.innerText();
  await command("固定行へ移動");
  await methodRow.and(page.locator(":focus")).waitFor();
  if (screenshots) await page.screenshot({ path: `${screenshots}-ja.png` });
  await page.keyboard.press("ArrowUp");
  await classRow.and(page.locator(":focus")).waitFor();
  await page.keyboard.press("ArrowDown");
  await methodRow.and(page.locator(":focus")).waitFor();
  const deferredBlur = await holdStickyBlur(methodRow);
  try {
    await page.keyboard.press("Escape");
    await editorFocus.waitFor();
    assert.equal(await activeLine.innerText(), lineBeforeFocus);
    assert.equal(
      await deferredBlur.evaluate(({ pending }) => pending),
      2,
      "固定行の blur と focusout の後処理を保留できませんでした。",
    );

    await command("固定行へ移動");
    await methodRow.and(page.locator(":focus")).waitFor();
  } finally {
    await deferredBlur.evaluate((blur) => blur.release());
    await deferredBlur.dispose();
  }
  await page.keyboard.press("ArrowUp");
  await classRow.and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Enter");
  await activeLine.filter({ hasText: /^1$/ }).waitFor();
  await editorFocus.waitFor();

  const files = page.getByRole("region", { name: "ファイル一覧" });
  await files.getByRole("button", { name: "invoice.ts", exact: true }).click();
  await scrollInsideClass("Invoice");
  const invoiceRow = stickyRows.filter({ hasText: "class Invoice" });
  await invoiceRow.waitFor();
  await stickyRows.filter({ hasText: "amount()" }).waitFor();
  assert.equal(await classRow.count(), 0);

  await page.evaluate(() => localStorage.setItem("grove.locale", "en"));
  await page.setViewportSize({ width: 940, height: 640 });
  await page.reload();
  await scrollInsideClass("Invoice");
  await invoiceRow.waitFor();
  await invoiceRow.click({ button: "right" });
  assert.equal(await page.getByRole("menu").count(), 0);
  await editorFocus.waitFor();
  await command("Focus sticky lines");
  await stickyRows
    .filter({ hasText: "amount()" })
    .and(page.locator(":focus"))
    .waitFor();
  if (screenshots)
    await page.screenshot({ path: `${screenshots}-en-narrow.png` });
  await page.keyboard.press("Escape");
  await editorFocus.waitFor();

  await page.getByRole("button", { name: /^Changes 1$/ }).click();
  await page.getByRole("button", { name: /shipment\.ts/ }).click();
  const diff = page.locator(".monaco-diff-editor");
  await clickVisibleCode(diff, 0.75);
  await page.keyboard.press("PageDown");
  await page.keyboard.press("PageDown");
  assert.equal(await diff.locator(".sticky-widget").count(), 0);

  await page.getByRole("button", { name: "Files", exact: true }).click();
  await page
    .getByRole("region", { name: "Files" })
    .getByRole("button", { name: "invoice.ts", exact: true })
    .click();
  await scrollInsideClass("Invoice");
  await invoiceRow.waitFor();
  const bounds = await host.boundingBox();
  assert(bounds);
  await page.mouse.click(bounds.x + 140, bounds.y + 150, { button: "right" });
  // Monaco 0.58 ignores menu mouse-up events for 100 ms after opening.
  await page
    .getByRole("menuitem", { name: "Hide sticky lines" })
    .click({ delay: 120 });
  await invoiceRow.waitFor({ state: "hidden" });
  await page.reload();
  await scrollInsideClass("Invoice");
  assert.equal(await stickyRows.count(), 0);
  assert.deepEqual(errors, []);
  assert.deepEqual(await page.locator(".toast").allTextContents(), []);
} finally {
  await browser?.close();
  await service.shutdown();
  service.store.db.close();
  await rm(directory, { force: true, recursive: true });
}
