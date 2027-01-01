import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import { editorRequests } from "./fixtures/editorRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const activePath = "prices.txt";
const saved = "header stays\ncurrent price\n";
const copied = "archived price: 80\n履歴からコピー";
const titleJa = "貼り付けたテキストと比較";
const titleEn = "Compare with pasted text";
const screenshots = process.env.GROVE_PASTED_SCREENSHOTS;

async function openEditor(
  page: Page,
  requests: ReturnType<typeof editorRequests>,
  session: string,
  locale: "ja" | "en",
) {
  page.setDefaultTimeout(8_000);
  await page.exposeFunction("invoke", requests.invoke);
  await page.addInitScript(
    ({ session, locale, activePath }) => {
      localStorage.setItem("grove.locale", locale);
      localStorage.setItem("current", JSON.stringify(session));
      localStorage.setItem("selected", JSON.stringify(activePath));
      localStorage.setItem("editing", "true");
      window.grove = { invoke: window.invoke, on: () => () => {} };
      Object.defineProperty(navigator.clipboard, "readText", {
        value: () => {
          document.documentElement.dataset.clipboardRead = "true";
          throw Error("Unexpected programmatic clipboard read");
        },
      });
    },
    { session, locale, activePath },
  );
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
  await page.context().grantPermissions(["clipboard-write"]);
  const editor = page.locator('.gc-file-host[aria-busy="false"]');
  await editor.getByText("current price", { exact: true }).waitFor();
  return editor;
}

async function seedClipboard(page: Page) {
  await page.bringToFront();
  await page.evaluate((text) => navigator.clipboard.writeText(text), copied);
}

async function capture(page: Page, state: string) {
  if (screenshots)
    await page.screenshot({ path: `${screenshots}-${state}.png` });
}

test("貼り付けたテキストを未保存のエディターと比較する", async (context) => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-pasted-comparison-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repo = join(scratch, "repo");
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  const requests = editorRequests(service.api);
  const browser = await launchChromium();
  const errors: string[] = [];
  try {
    await mkdir(repo);
    await writeFile(join(repo, activePath), saved);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    git("add", activePath);
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.api.create(repo, "貼り付けと比較");
    const englishSession = await service.api.create(repo, "English comparison");

    await context.test(
      "選択範囲から比較し、全文と左右の表示を切り替える",
      async () => {
        const page = await browser.newPage({
          viewport: { width: 1200, height: 780 },
        });
        page.on("pageerror", (error) => errors.push(error.message));
        try {
          const editor = await openEditor(page, requests, session.id, "ja");
          await seedClipboard(page);
          await editor.getByText("current price", { exact: true }).click();
          await page.keyboard.press("End");
          await page.keyboard.insertText(": draft");
          await editor
            .getByText("current price: draft", { exact: true })
            .waitFor();
          for (const _ of "draft") await page.keyboard.press("Shift+ArrowLeft");

          await page
            .getByRole("button", { name: "このファイルの操作" })
            .press("Enter");
          await page
            .getByRole("searchbox", { name: "ファイルの操作を検索" })
            .fill("clipboard");
          await page
            .getByRole("button", { name: titleJa, exact: true })
            .press("Enter");

          const dialog = page.getByRole("dialog", { name: titleJa });
          const input = dialog.getByRole("textbox", {
            name: "貼り付けるテキスト",
          });
          await input.waitFor();
          assert(
            await input.evaluate(
              (element) => element === document.activeElement,
            ),
          );
          assert.equal(await input.inputValue(), "");
          const compare = dialog.getByRole("button", {
            name: "比較",
            exact: true,
          });
          assert(await compare.isDisabled());
          await page.keyboard.press("ControlOrMeta+v");
          assert.equal(await input.inputValue(), copied);
          const ime = await page.context().newCDPSession(page);
          await ime.send("Input.imeSetComposition", {
            text: "にほん",
            selectionStart: 3,
            selectionEnd: 3,
          });
          await page.keyboard.press("Escape");
          assert(await dialog.isVisible());
          await ime.send("Input.imeSetComposition", {
            text: "",
            selectionStart: 0,
            selectionEnd: 0,
          });
          assert.equal(await input.inputValue(), copied);
          await ime.detach();
          await capture(page, "input-ja");
          await compare.press("Enter");

          const original = dialog.locator(".original-in-monaco-diff-editor");
          const modified = dialog.locator(".modified-in-monaco-diff-editor");
          await original
            .getByRole("textbox", { name: "貼り付けたテキスト" })
            .waitFor({ state: "attached" });
          await modified
            .getByRole("textbox", { name: /選択範囲/ })
            .waitFor({ state: "attached" });
          await original
            .getByText("archived price: 80", { exact: true })
            .first()
            .waitFor();
          await modified.getByText("draft", { exact: true }).first().waitFor();
          assert.equal(
            await dialog.getByText("header stays", { exact: true }).count(),
            0,
          );
          assert.equal(
            await dialog.getByText("current price:", { exact: true }).count(),
            0,
          );
          await capture(page, "selection-ja");

          await dialog
            .getByRole("button", { name: "左右を入れ替え", exact: true })
            .press("Enter");
          await original.getByText("draft", { exact: true }).first().waitFor();
          await original
            .getByRole("textbox", { name: /選択範囲/ })
            .waitFor({ state: "attached" });
          await modified
            .getByRole("textbox", { name: "貼り付けたテキスト" })
            .waitFor({ state: "attached" });
          await modified
            .getByText("archived price: 80", { exact: true })
            .first()
            .waitFor();

          await dialog
            .getByRole("button", { name: "入力に戻る", exact: true })
            .press("Enter");
          assert.equal(await input.inputValue(), copied);
          await dialog
            .getByRole("radio", { name: "エディターの全文", exact: true })
            .check();
          await compare.press("Enter");
          await dialog
            .getByText("header stays", { exact: true })
            .first()
            .waitFor();
          await dialog
            .getByText("current price: draft", { exact: true })
            .first()
            .waitFor();

          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          assert(
            await editor.evaluate((host) =>
              host.contains(document.activeElement),
            ),
          );
          await editor
            .getByText("current price: draft", { exact: true })
            .waitFor();
          await page.keyboard.insertText("restored");
          await editor
            .getByText("current price: restored", { exact: true })
            .waitFor();
          await page.keyboard.press("ControlOrMeta+z");
          await editor
            .getByText("current price: draft", { exact: true })
            .waitFor();
          assert.equal(
            await readFile(join(session.cwd, activePath), "utf8"),
            saved,
          );
          assert.equal(await readFile(join(repo, activePath), "utf8"), saved);
          assert.equal(
            await page.evaluate(
              () => document.documentElement.dataset.clipboardRead,
            ),
            undefined,
          );

          await page
            .getByRole("button", { name: "このファイルの操作" })
            .press("Enter");
          await page
            .getByRole("button", { name: titleJa, exact: true })
            .press("Enter");
          assert.equal(await input.inputValue(), "");
        } finally {
          await page.close();
        }
      },
    );

    await context.test(
      "狭い英語表示で右クリックから未選択の全文を比較する",
      async () => {
        const page = await browser.newPage({
          viewport: { width: 390, height: 740 },
        });
        page.on("pageerror", (error) => errors.push(error.message));
        try {
          const editor = await openEditor(
            page,
            requests,
            englishSession.id,
            "en",
          );
          await seedClipboard(page);
          const line = editor.getByText("current price", { exact: true });
          await line.click();
          await line.click({ button: "right" });
          // Monaco 0.58 は誤選択を防ぐためメニューを開いてから100msは mouseup を無視する。
          await page
            .getByRole("menuitem", { name: titleEn, exact: true })
            .click({ delay: 120 });
          const dialog = page.getByRole("dialog", { name: titleEn });
          const input = dialog.getByRole("textbox", { name: "Text to paste" });
          await input.waitFor();
          assert(
            await input.evaluate(
              (element) => element === document.activeElement,
            ),
          );
          await page.keyboard.press("ControlOrMeta+v");
          assert.equal(await input.inputValue(), copied);
          await capture(page, "input-en-narrow");
          await dialog
            .getByRole("button", { name: "Compare", exact: true })
            .press("Enter");

          await dialog
            .getByText("header stays", { exact: true })
            .first()
            .waitFor();
          await dialog
            .getByText("archived price: 80", { exact: true })
            .first()
            .waitFor();
          assert(
            await dialog
              .locator("section")
              .evaluate(
                (panel) =>
                  panel.scrollWidth <= panel.clientWidth &&
                  panel.getBoundingClientRect().width <= innerWidth,
              ),
          );
          await capture(page, "diff-en-narrow");
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          assert(
            await editor.evaluate((host) =>
              host.contains(document.activeElement),
            ),
          );
          await line.waitFor();
          assert.equal(
            await readFile(join(englishSession.cwd, activePath), "utf8"),
            saved,
          );
        } finally {
          await page.close();
        }
      },
    );
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await requests.drain();
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
