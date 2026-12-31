import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Browser, Locator, Page } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const screenshots = process.env.GROVE_SCROLL_SCREENSHOTS;
const file = "workflow.md";
const start = "開始 / Start";
const review = "確認 / Review";
const resume = "再確認 / Recheck";
const finish = "完了 / Finish";
const selectedText = "確認結果を作業記録に残す。";
const paragraphs = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => [
    `${prefix} ${index + 1}`,
    "",
  ]).flat();
const lines = [
  `# ${start}`,
  "",
  selectedText,
  "",
  "```mermaid",
  "flowchart TD",
  ...Array.from({ length: 24 }, (_, index) => `S${index} --> S${index + 1}`),
  "```",
  "",
  `## ${review}`,
  "",
  ...paragraphs("確認項目", 10),
  `## ${resume}`,
  "",
  ...paragraphs("再確認項目", 10),
  `## ${finish}`,
  "",
  ...paragraphs("完了項目", 12),
  "```mermaid",
  "flowchart LR",
  "Finish --> Archive",
  "```",
  "",
  ...paragraphs("保存項目", 60),
];
const markdown = lines.join("\n");

async function wheel(page: Page, pane: Locator, pixels: number) {
  const bounds = await pane.boundingBox();
  assert(bounds);
  await page.mouse.move(
    bounds.x + bounds.width / 2,
    bounds.y + bounds.height / 2,
  );
  await page.mouse.wheel(0, Math.round(pixels));
}

async function afterScroll(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      }),
  );
}

async function sourceHeadingOffset(editor: Locator, heading: string) {
  const index = lines.findIndex((line) => line.endsWith(` ${heading}`));
  assert(index >= 0, heading);
  return editor.evaluate((scrollArea, lineIndex) => {
    const row = scrollArea.querySelector<HTMLElement>(".view-line");
    if (!row) throw new Error("原稿の表示行がありません。");
    return (
      row.getBoundingClientRect().top -
      row.offsetTop +
      row.offsetHeight * lineIndex -
      scrollArea.getBoundingClientRect().top
    );
  }, index);
}

async function scrollSourceTo(page: Page, editor: Locator, heading: string) {
  const scrollbar = editor.locator(".scrollbar.vertical");
  await editor.hover();
  const track = await scrollbar.boundingBox();
  const thumb = await scrollbar.locator(".slider").boundingBox();
  const document = await editor.locator(".view-lines").boundingBox();
  const viewport = await editor.boundingBox();
  assert(track && thumb && document && viewport);
  const offset = await sourceHeadingOffset(editor, heading);
  const travel = track.height - thumb.height;
  const scrollRange = document.height - viewport.height;
  assert(travel > 0 && scrollRange > 0);
  const delta = ((offset - 6) * travel) / scrollRange;
  const x = thumb.x + thumb.width / 2;
  const y = thumb.y + thumb.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + delta);
  await page.mouse.up();
  await afterScroll(page);
  const finalOffset = await sourceHeadingOffset(editor, heading);
  assert(
    finalOffset >= 0 && finalOffset <= 12,
    `原稿の「${heading}」を先頭付近に表示できませんでした (${finalOffset}px)。`,
  );
}

async function previewHeadingOffset(heading: Locator) {
  return heading.evaluate((element) => {
    const pane = element.closest(".document-preview");
    if (!pane) throw new Error("Markdown プレビューがありません。");
    return (
      element.getBoundingClientRect().top - pane.getBoundingClientRect().top
    );
  });
}

async function scrollPreviewTo(page: Page, preview: Locator, heading: Locator) {
  await wheel(page, preview, (await previewHeadingOffset(heading)) - 10);
  await afterScroll(page);
}

async function headingNearTop(
  page: Page,
  pane: Locator,
  selector: string,
  heading: string,
) {
  const element = await pane.elementHandle();
  assert(element);
  try {
    await page.waitForFunction(
      ({ element, selector, heading }) => {
        const row = Array.from(element.querySelectorAll(selector)).find((row) =>
          row.textContent?.replace(/\s+/g, " ").endsWith(heading),
        );
        if (!row) return false;
        const offset =
          row.getBoundingClientRect().top - element.getBoundingClientRect().top;
        return offset >= -4 && offset <= 72;
      },
      { element, selector, heading },
    );
  } finally {
    await element.dispose();
  }
}

void test("縦に長い図を挟む原稿とプレビューの表示位置を両方向で合わせる", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-markdown-scroll-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repository");
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  let browser: Browser | undefined;
  try {
    await mkdir(repository);
    await writeFile(join(repository, file), markdown);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", file);
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.api.create(repository, "確認手順を読む");
    browser = await launchChromium();

    for (const locale of ["ja", "en"] as const) {
      const page = await browser.newPage({
        viewport: { width: locale === "ja" ? 1280 : 860, height: 820 },
      });
      page.setDefaultTimeout(5_000);
      const errors: string[] = [];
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
          if (window !== window.top) return;
          localStorage.setItem("grove.locale", locale);
          localStorage.setItem("current", JSON.stringify(id));
          localStorage.setItem("editing", "true");
          localStorage.setItem("selected", JSON.stringify(file));
          window.grove = { invoke: window.invoke, on: () => () => {} };
        },
        { id: session.id, file, locale },
      );
      await page.goto(new URL("../dist/index.html", import.meta.url).href);
      await page
        .getByRole("button", {
          name: locale === "ja" ? "プレビュー" : "Preview",
          exact: true,
        })
        .press("Enter");

      const host = page.locator('.gc-file-host[aria-busy="false"]');
      const editor = host.locator(".editor-scrollable");
      const preview = page.getByRole("region", {
        name: locale === "ja" ? "Markdown プレビュー" : "Markdown preview",
        exact: true,
      });
      const sync = page.getByRole("checkbox", {
        name: locale === "ja" ? "スクロールを同期" : "Sync scrolling",
        exact: true,
      });
      assert(await sync.isChecked());
      const reviewHeading = preview.getByRole("heading", { name: review });
      await reviewHeading.waitFor();
      const sourceBounds = await editor.boundingBox();
      const previewBounds = await preview.boundingBox();
      assert(sourceBounds && previewBounds);
      assert(sourceBounds.y + sourceBounds.height <= previewBounds.y + 1);

      const finishHeading = preview.getByRole("heading", { name: finish });
      const beforeDiagram = await previewHeadingOffset(reviewHeading);
      const showDiagram = preview.getByRole("button", {
        name: locale === "ja" ? "Mermaid の図を表示" : "Show Mermaid diagram",
      });
      await showDiagram.first().press("Enter");
      const image = preview.getByRole("img", {
        name: locale === "ja" ? "Mermaid の図" : "Mermaid diagram",
      });
      assert(
        await image.evaluate(async (element: HTMLImageElement) => {
          await element.decode();
          return element.naturalHeight > 0;
        }),
      );
      const diagramGrowth =
        (await previewHeadingOffset(reviewHeading)) - beforeDiagram;
      assert(
        diagramGrowth > previewBounds.height,
        `図を開くと表示位置がずれる条件を作る (${diagramGrowth}px)`,
      );

      await page
        .context()
        .grantPermissions(["clipboard-read", "clipboard-write"]);
      await host.locator(".editor-scrollable").click();
      await page.keyboard.press("Control+Home");
      await host
        .locator(".view-line")
        .filter({ hasText: selectedText })
        .click();
      await page.keyboard.press("Home");
      await page.keyboard.press("Shift+End");
      async function verifySelection() {
        assert.equal(await host.locator(":focus").count(), 1);
        await page.evaluate(() => navigator.clipboard.writeText(""));
        await page.keyboard.press("Control+c");
        assert.equal(
          await page.evaluate(() => navigator.clipboard.readText()),
          selectedText,
        );
      }
      await verifySelection();

      await scrollSourceTo(page, editor, review);
      await headingNearTop(page, preview, "h2", review);
      await verifySelection();
      if (screenshots)
        await page.screenshot({ path: `${screenshots}-${locale}.png` });

      await scrollPreviewTo(page, preview, finishHeading);
      await headingNearTop(page, editor, ".view-line", finish);
      await verifySelection();

      await sync.uncheck();
      const editorOffset = await sourceHeadingOffset(editor, finish);
      const startHeading = preview.getByRole("heading", { name: start });
      await scrollPreviewTo(page, preview, startHeading);
      await headingNearTop(page, preview, "h1", start);
      assert.equal(await sourceHeadingOffset(editor, finish), editorOffset);
      const previewOffset = await previewHeadingOffset(startHeading);
      await scrollSourceTo(page, editor, resume);
      assert.equal(await previewHeadingOffset(startHeading), previewOffset);

      await sync.check();
      await afterScroll(page);
      await headingNearTop(page, editor, ".view-line", resume);
      await headingNearTop(page, preview, "h2", resume);
      await scrollPreviewTo(page, preview, finishHeading);
      await headingNearTop(page, editor, ".view-line", finish);
      assert(
        await sync.evaluate((checkbox) => checkbox === document.activeElement),
      );
      await page.keyboard.press("Tab");
      assert(
        await preview.evaluate((element) => document.activeElement === element),
      );
      const topBeforePageDown = await sourceHeadingOffset(editor, finish);
      await page.keyboard.press("PageDown");
      await page.waitForFunction((before) => {
        const heading = Array.from(
          document.querySelectorAll(".document-preview h2"),
        ).at(-1);
        const panel = heading?.closest(".document-preview");
        return (
          heading &&
          panel &&
          heading.getBoundingClientRect().top -
            panel.getBoundingClientRect().top <
            before
        );
      }, -50);
      await afterScroll(page);
      assert((await sourceHeadingOffset(editor, finish)) < topBeforePageDown);
      assert(
        await preview.evaluate((element) => document.activeElement === element),
      );
      // 上の図が閉じて高さが変わっても、いま開いた下の図を読めること。
      await showDiagram.click();
      await image.evaluate((element: HTMLImageElement) => element.decode());
      await afterScroll(page);
      const visiblePanel = await preview.boundingBox();
      assert(visiblePanel);
      const opened = await image.boundingBox();
      assert(
        opened &&
          opened.y >= visiblePanel.y &&
          opened.y < visiblePanel.y + visiblePanel.height,
      );
      if (screenshots)
        await page.screenshot({ path: `${screenshots}-${locale}-second.png` });
      const size = page.getByRole("combobox", {
        name: locale === "ja" ? "文字サイズ" : "Text size",
        exact: true,
      });
      await size.waitFor();
      const paragraph = preview.getByText(selectedText, { exact: true });
      const code = preview.locator("pre").first();
      const font = (locator: Locator) =>
        locator.evaluate((element) => getComputedStyle(element).fontSize);
      assert.equal(await size.inputValue(), "14");
      assert.equal(await font(paragraph), "14px");
      assert.equal(await font(code), "12px");
      await scrollPreviewTo(page, preview, finishHeading);
      await headingNearTop(page, editor, ".view-line", finish);
      const originalPosition = await sourceHeadingOffset(editor, finish);
      const closeDiagram = preview.getByRole("button", {
        name:
          locale === "ja" ? "Mermaid の図を閉じる" : "Close Mermaid diagram",
      });
      const controlFont = await font(closeDiagram);
      await size.press("End");
      await afterScroll(page);
      assert.equal(await size.inputValue(), "28");
      assert.equal(await font(paragraph), "28px");
      assert.equal(await font(code), "24px");
      assert.equal(await font(closeDiagram), controlFont);
      assert.equal(await image.count(), 1);
      assert(
        await size.evaluate((element) => element === document.activeElement),
      );
      await headingNearTop(page, preview, "h2", finish);
      assert.equal(await sourceHeadingOffset(editor, finish), originalPosition);
      if (screenshots)
        await page.screenshot({ path: `${screenshots}-${locale}-size.png` });
      await sync.uncheck();
      await scrollPreviewTo(page, preview, reviewHeading);
      await headingNearTop(page, preview, "h2", review);
      await size.press("Home");
      await afterScroll(page);
      assert.equal(await font(paragraph), "12px");
      assert.equal(await sourceHeadingOffset(editor, finish), originalPosition);
      await headingNearTop(page, preview, "h2", review);
      const side = page.getByRole("button", {
        name: locale === "ja" ? "左右に並べる" : "Side by side",
        exact: true,
      });
      const stack = page.getByRole("button", {
        name: locale === "ja" ? "上下に並べる" : "Stack vertically",
        exact: true,
      });
      async function verifyLayout(horizontal: boolean) {
        await afterScroll(page);
        const source = await host.boundingBox();
        const result = await preview.boundingBox();
        assert(source && result);
        if (horizontal) {
          assert(source.x + source.width <= result.x + 1);
          assert(source.width >= 300 && result.width >= 300);
          assert(result.height > source.height * 0.7);
        } else {
          assert(source.y + source.height <= result.y + 1);
          assert(result.height > 90);
        }
      }
      await sync.uncheck();
      await page.setViewportSize({ width: 1600, height: 860 });
      await side.and(page.locator(":not([aria-disabled=true])")).waitFor();
      await side.press("Enter");
      await stack.waitFor();
      await verifyLayout(true);
      assert.equal(await image.count(), 1);
      assert.equal(await sync.isChecked(), false);
      assert(
        await stack.evaluate((button) => button === document.activeElement),
      );
      if (screenshots)
        await page.screenshot({
          path: screenshots + "-" + locale + "-side.png",
        });
      await page.setViewportSize({ width: 860, height: 820 });
      await side.waitFor();
      await verifyLayout(false);
      assert(await side.isDisabled());
      if (screenshots)
        await page.screenshot({
          path: screenshots + "-" + locale + "-narrow.png",
        });
      await page.setViewportSize({ width: 1600, height: 860 });
      await stack.waitFor();
      await verifyLayout(true);
      assert.equal(await image.count(), 1);
      assert.equal(await sync.isChecked(), false);
      await sync.check();
      await scrollSourceTo(page, editor, review);
      await headingNearTop(page, preview, "h2", review);
      if (screenshots)
        await page.screenshot({
          path: screenshots + "-" + locale + "-review.png",
        });
      await stack.press("Enter");
      await side.waitFor();
      await verifyLayout(false);
      assert(await sync.isChecked());
      await side.press("Enter");
      await stack.waitFor();
      await page.reload();
      await page
        .getByRole("button", {
          name: locale === "ja" ? "プレビュー" : "Preview",
          exact: true,
        })
        .press("Enter");
      await stack.waitFor();
      await reviewHeading.waitFor();
      assert.equal(await font(paragraph), "12px");
      await size.selectOption("14");
      assert.equal(await font(paragraph), "14px");
      await verifyLayout(true);
      await stack.press("Enter");
      await side.waitFor();
      await host.locator(".editor-scrollable").click();
      await page.keyboard.press("Control+a");
      const html = Array.from(
        { length: 100 },
        (_, i) => `<div>項目${i}</div>`,
      ).join("\n");
      await page.keyboard.insertText(html);
      await preview.getByText("項目99", { exact: true }).waitFor();
      await afterScroll(page);
      const midpoint = await preview.evaluate(
        (element) =>
          (element.scrollHeight - element.clientHeight) / 2 - element.scrollTop,
      );
      await wheel(page, preview, midpoint);
      async function verifyRatio() {
        await afterScroll(page);
        const ratio = await preview.evaluate(
          (element) =>
            element.scrollTop / (element.scrollHeight - element.clientHeight),
        );
        const scrollbar = editor.locator(".scrollbar.vertical");
        await editor.hover();
        const track = await scrollbar.boundingBox();
        const thumb = await scrollbar.locator(".slider").boundingBox();
        assert(track && thumb);
        const sourceRatio = (thumb.y - track.y) / (track.height - thumb.height);
        assert(ratio > 0.3 && ratio < 0.7);
        assert(
          Math.abs(ratio - sourceRatio) < 0.01,
          `原稿と HTML の表示位置が一致しません (${sourceRatio}, ${ratio})`,
        );
      }
      await verifyRatio();
      await side.press("Enter");
      await stack.waitFor();
      await verifyRatio();
      await editor.click();
      await page.keyboard.press("Control+a");
      await page.keyboard.insertText(
        [
          "```mermaid",
          "flowchart TD",
          Array.from({ length: 24 }, (_, index) => "S" + index).join(" --> "),
          "```",
        ].join("\n"),
      );
      await showDiagram.press("Enter");
      await image.evaluate((element: HTMLImageElement) => element.decode());
      await afterScroll(page);
      await wheel(page, preview, 600);
      await afterScroll(page);
      const diagramTop = await previewHeadingOffset(image);
      const beforeStack = await preview.evaluate(
        (element) => element.scrollTop,
      );
      assert(beforeStack > 400);
      await size.selectOption("28");
      await afterScroll(page);
      assert.equal(
        Math.round(await previewHeadingOffset(image)),
        Math.round(diagramTop),
      );
      await size.selectOption("14");
      await afterScroll(page);
      await stack.press("Enter");
      await side.waitFor();
      await afterScroll(page);
      assert.equal(
        await preview.evaluate((element) => element.scrollTop),
        beforeStack,
      );
      assert.deepEqual(errors, []);
      assert.equal(await readFile(join(session.cwd, file), "utf8"), markdown);
      await page.close();
    }
  } catch (error) {
    const page = browser?.contexts().at(-1)?.pages().at(-1);
    if (screenshots && page)
      await page
        .screenshot({ path: `${screenshots}-error.png` })
        .catch(() => {});
    throw error;
  } finally {
    await browser?.close();
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
