import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

declare global {
  interface Window {
    codePatternFixture: {
      hold: () => void;
      received: () => boolean;
      deliver: () => void;
    };
  }
}

const scratch = await mkdtemp(join(tmpdir(), "grove-code-pattern-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repo = join(scratch, "repo");
const service = new Service(join(scratch, "profile.sqlite"), () => {});
const browser = await launchChromium();
const screenshots = process.env.GROVE_CODE_PATTERN_SCREENSHOTS;
const file = "orders.ts";
const jsxFile = "views.tsx";
const saved = [
  'const label = "verify(hidden.id, hidden.id)";',
  "// verify(hidden.id, hidden.id)",
  "function review() {",
  "  verify(order.id, order.id);",
  "  verify(order.id, sale.id);",
  "}",
  "",
].join("\n");
const jsx = "const banner = <Card value={item.total} />;\n";
const errors: string[] = [];

async function openFile(
  page: Page,
  sessionId: string,
  path: string,
  locale: "ja" | "en",
) {
  page.setDefaultTimeout(8_000);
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
    ({ sessionId, path, locale }) => {
      localStorage.setItem("grove.locale", locale);
      localStorage.setItem("current", JSON.stringify(sessionId));
      localStorage.setItem("selected", JSON.stringify(path));
      localStorage.setItem("editing", "true");
      window.grove = { invoke: window.invoke, on: () => () => {} };
      const NativeWorker = window.Worker;
      let holdNext = false;
      let delayed: (() => void) | undefined;
      window.codePatternFixture = {
        hold: () => {
          holdNext = true;
        },
        received: () => delayed !== undefined,
        deliver: () => {
          const response = delayed;
          if (!response) throw Error("保留された検索結果がありません。");
          delayed = undefined;
          response();
        },
      };
      window.Worker = class extends NativeWorker {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(url, options);
          if (!String(url).includes("/codePattern.worker-")) return;
          this.addEventListener("message", (event: MessageEvent<unknown>) => {
            if (!holdNext) return;
            holdNext = false;
            event.stopImmediatePropagation();
            delayed = () =>
              this.dispatchEvent(
                new MessageEvent("message", { data: event.data }),
              );
          });
        }
      };
    },
    { sessionId, path, locale },
  );
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
}

try {
  await mkdir(repo);
  await writeFile(join(repo, file), saved);
  await writeFile(join(repo, jsxFile), jsx);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repo, "コードの形を調べる");

  const japanese = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  await openFile(japanese, session.id, file, "ja");
  const draftEditor = japanese.locator('.gc-file-host[aria-busy="false"]');
  await draftEditor.locator(".view-line").nth(4).click();
  await japanese.keyboard.press("End");
  await japanese.keyboard.press("Enter");
  await japanese.keyboard.insertText("verify(draft.id, draft.id);");
  await draftEditor
    .locator(".view-line")
    .filter({ hasText: /verify\(draft.id,\s*draft.id\)/ })
    .waitFor();
  await japanese.getByRole("button", { name: "構文検索" }).click();
  const panel = japanese.getByRole("region", { name: "構文検索" });
  const example = panel.getByRole("textbox", { name: "コード例" });
  assert(await example.evaluate((input) => input === document.activeElement));
  await example.fill("verify($value$, $value$)");
  await example.press("Control+Enter");
  await panel.getByRole("status").getByText("2 件", { exact: true }).waitFor();
  assert.deepEqual(
    await panel.getByRole("list").locator("code").allTextContents(),
    ["verify(order.id, order.id)", "verify(draft.id, draft.id)"],
  );
  if (screenshots) await japanese.screenshot({ path: `${screenshots}-ja.png` });

  const row = panel.getByRole("button", { name: /6 行・3 列/ });
  await row.press("Enter");
  assert(
    await draftEditor.evaluate((host) => host.contains(document.activeElement)),
  );
  await japanese.keyboard.insertText("/* checked */ ");
  await draftEditor.getByText(/checked/).waitFor();
  await panel
    .getByRole("alert")
    .getByText(/本文が変わりました/)
    .waitFor();
  assert.equal(await panel.getByRole("listitem").count(), 0);
  await example.press("Control+Enter");
  await panel.getByRole("button", { name: /6 行・17 列/ }).waitFor();

  await example.evaluate((input) => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        isComposing: true,
        bubbles: true,
      }),
    );
  });
  assert(await panel.isVisible());
  await example.press("Escape");
  await panel.waitFor({ state: "hidden" });
  assert(
    await draftEditor.evaluate((host) => host.contains(document.activeElement)),
  );
  assert.equal(await readFile(join(session.cwd, file), "utf8"), saved);
  await japanese.close();

  const english = await browser.newPage({
    viewport: { width: 820, height: 780 },
  });
  await openFile(english, session.id, jsxFile, "en");
  await english.getByRole("button", { name: "Code pattern search" }).click();
  const narrow = english.getByRole("region", { name: "Code pattern search" });
  const narrowExample = narrow.getByRole("textbox", { name: "Code example" });
  await narrowExample.fill("<$Tag$ value={$value$} />");
  await narrow.getByRole("button", { name: "Find", exact: true }).click();
  await narrow
    .getByRole("status")
    .getByText("1 result", { exact: true })
    .waitFor();
  const match = narrow.getByRole("button", { name: /Line 1, column 16/ });
  assert.match(await match.innerText(), /<Card value=\{item.total\} \/>/);
  assert(
    await match.evaluate((result) => {
      const bounds = result.getBoundingClientRect();
      const panel = result.closest("section")?.getBoundingClientRect();
      return (
        !!panel && bounds.right <= panel.right && bounds.bottom <= panel.bottom
      );
    }),
    "狭い画面でも構文検索の結果を読める",
  );
  if (screenshots) await english.screenshot({ path: `${screenshots}-en.png` });

  await english.evaluate(() => window.codePatternFixture.hold());
  await narrowExample.press("Control+Enter");
  await english.waitForFunction(() => window.codePatternFixture.received());
  await narrow
    .getByRole("status")
    .getByText("Searching…", { exact: true })
    .waitFor();
  await english.keyboard.press("Shift");
  await english.keyboard.press("Shift");
  await english.getByTestId("search").fill(file);
  await english
    .locator(".palette .selected")
    .filter({ hasText: file })
    .waitFor();
  await english.keyboard.press("Enter");
  await narrow.waitFor({ state: "hidden" });
  await english
    .locator(".gc-file-host")
    .locator(".view-line")
    .filter({ hasText: /function\s*review/ })
    .waitFor();
  await english.evaluate(() => window.codePatternFixture.deliver());
  assert.equal(await narrow.count(), 0);
  await english.getByRole("button", { name: "Code pattern search" }).click();
  assert.equal(await narrowExample.inputValue(), "");
  await narrowExample.fill("verify($missing$");
  await narrow.getByRole("button", { name: "Find", exact: true }).click();
  await narrow
    .getByRole("alert")
    .getByText(/Check the syntax of the code example/)
    .waitFor();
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
