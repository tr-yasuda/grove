import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { _electron, type Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const root = resolve(import.meta.dirname, "..");
const native = process.env.GROVE_COMPARISON_ELECTRON === "1";
const evidenceFiles = process.env.GROVE_COMPARISON_SCREENSHOTS;
const screenshotPath = "test-output/browser/確認.png";

function checkoutPage(version: string, color: string) {
  return `<!doctype html><meta charset="utf-8"><style>
    body { margin: 0; height: 100vh; font: 24px sans-serif; color: white; }
    main { padding: 25px; } h1 { margin: 0 0 12px; font-size: 28px; }
    output { display: block; margin-top: 12px; }
  </style><main><h1>Checkout · ${version}</h1>
  <button onclick="document.body.style.background='${color}'; document.querySelector('output').textContent='Order confirmed'">Confirm order</button>
  <output>Awaiting confirmation</output></main>`;
}

const screenTask = `import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { launchChromium } from ${JSON.stringify(new URL("./chromium.ts", import.meta.url).href)};
const browser = await launchChromium();
try {
  const page = await browser.newPage({ viewport: { width: 480, height: 240 }, deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(resolve('checkout.html')).href);
  await page.getByRole('button', { name: 'Confirm order' }).click();
  assert.equal(await page.getByRole('status').textContent(), 'Order confirmed');
  await page.screenshot({ path: '${screenshotPath}' });
} finally {
  await browser.close();
}
`;

async function openPair(page: Page, locale: "ja" | "en") {
  await page.getByTestId("run-tasks").press("Enter");
  const tasks = page.getByRole("dialog", {
    name: locale === "ja" ? "ビルド・テスト" : "Build & test",
  });
  await tasks.getByRole("button", { name: "Make make test" }).press("Enter");
  await tasks
    .getByRole("button", {
      name: locale === "ja" ? "2つの版で挙動を比較" : "Compare two snapshots",
    })
    .press("Enter");
  return tasks;
}

async function verifyScreenshots(page: Page, locale: "ja" | "en") {
  const sides = ["A", "B"];
  let leftRightEdge = 0;
  const viewportWidth = await page.evaluate(() => window.innerWidth);
  for (const [index, side] of sides.entries()) {
    const image = page.getByRole("img", {
      name:
        locale === "ja"
          ? `${side} のタスク出力画像`
          : `${side} task screenshot`,
    });
    await image.waitFor();
    const box = await image.boundingBox();
    assert(box && box.width > 0);
    assert(
      box.x >= 0 && box.x + box.width <= viewportWidth,
      "画像が画面幅に収まります",
    );
    if (index === 0) leftRightEdge = box.x + box.width;
    else assert(box.x >= leftRightEdge, "A と B の画像が横に並びます");
    const data = await image.evaluate(async (element: HTMLImageElement) => {
      await element.decode();
      const canvas = document.createElement("canvas");
      canvas.width = element.naturalWidth;
      canvas.height = element.naturalHeight;
      const context = canvas.getContext("2d")!;
      context.drawImage(element, 0, 0);
      return {
        dimensions: [canvas.width, canvas.height],
        color: [...context.getImageData(450, 210, 1, 1).data],
      };
    });
    assert.deepEqual(data.dimensions, [480, 240]);
    assert.deepEqual(
      data.color,
      index === 0 ? [122, 30, 58, 255] : [17, 110, 74, 255],
    );
  }
  if (evidenceFiles) {
    const pair = page.getByRole("region", {
      name: locale === "ja" ? "タスクのスクリーンショット" : "Task screenshots",
    });
    await pair.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${evidenceFiles}-${locale}.png` });
  }
}

test(
  "同じブラウザー操作を2つの版で撮影し、対応するタスク画像を比較する",
  { timeout: 100_000 },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-job-images-"));
    const repository = join(scratch, "repository");
    const profile = join(scratch, "profile");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const database = join(profile, "grove.sqlite");
    let service: Service | undefined;
    try {
      await mkdir(repository);
      await mkdir(profile);
      await writeFile(
        join(repository, "Makefile"),
        "test:\n\t@node capture.mjs\n",
      );
      await writeFile(join(repository, "capture.mjs"), screenTask);
      await writeFile(join(repository, ".gitignore"), "/test-output/\n");
      await writeFile(
        join(repository, "checkout.html"),
        checkoutPage("Before", "#7a1e3a"),
      );
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      service = new Service(database, () => {});
      const source = await service.api.create(repository, "Checkout");
      await service.api.inspect(source.id);
      await writeFile(
        join(source.cwd, "checkout.html"),
        checkoutPage("After", "#116e4a"),
      );
      await service.api.inspect(source.id);
      if (native) {
        await service.shutdown();
        service.store.db.close();
        service = undefined;
      }
      const browser = native ? undefined : await launchChromium();
      const executable: unknown = native
        ? createRequire(import.meta.url)("electron")
        : undefined;
      const openApp = async () =>
        typeof executable === "string"
          ? _electron.launch({
              executablePath: executable,
              args: [
                root,
                `--user-data-dir=${profile}`,
                ...process.argv.slice(2),
              ],
              cwd: root,
              chromiumSandbox: true,
            })
          : undefined;
      let app = await openApp();
      try {
        async function renderer(locale: "ja" | "en") {
          const page = browser
            ? await browser.newPage({
                viewport: { width: locale === "ja" ? 1330 : 520, height: 800 },
              })
            : await app!.firstWindow();
          page.setDefaultTimeout(20_000);
          if (service) {
            const handlers = {
              ...service.api,
              choose: async () => repository,
              terminal: async () => {},
              input: () => {},
              terminalDrained: () => {},
              flushDraftStorage: () => {},
              reloadRenderer: async () => {},
              setDialogLanguage: () => {},
              pluginCatalog: async () => "[]",
            };
            await page.exposeFunction(
              "invoke",
              (operation: string, ...args: unknown[]) =>
                dispatchDesktopRequest(handlers, operation, args),
            );
            await page.addInitScript(() => {
              window.grove = {
                invoke: Reflect.get(window, "invoke"),
                on: () => () => {},
              };
            });
            await page.goto(
              new URL("../dist/index.html", import.meta.url).href,
            );
          }
          await page.evaluate(
            (language) => localStorage.setItem("grove.locale", language),
            locale,
          );
          await page.reload();
          await page
            .getByRole("region", {
              name: locale === "ja" ? "セッション一覧" : "Session list",
            })
            .getByTitle(source.cwd, { exact: true })
            .click();
          return page;
        }
        const japanese = await renderer("ja");
        const tasks = await openPair(japanese, "ja");
        await tasks
          .getByRole("textbox", { name: "PNG の出力パス（任意）" })
          .fill(screenshotPath);
        const run = tasks.getByRole("button", { name: "2つの版で実行" });
        if (evidenceFiles) {
          await run.scrollIntoViewIfNeeded();
          await japanese.screenshot({
            path: `${evidenceFiles}-ja-confirm.png`,
          });
        }
        await run.press("Enter");
        await verifyScreenshots(japanese, "ja");
        if (app) {
          await app.close();
          app = undefined;
          app = await openApp();
        } else {
          await japanese.close();
          assert(service);
          await service.shutdown();
          service.store.db.close();
          service = undefined;
          service = new Service(database, () => {});
        }
        const english = await renderer("en");
        const reopenedTasks = await openPair(english, "en");
        await verifyScreenshots(english, "en");
        await reopenedTasks
          .getByRole("button", { name: "Remove saved images from history" })
          .press("Enter");
        await reopenedTasks
          .getByText("The saved image was removed from history.")
          .first()
          .waitFor();
        assert.equal(
          await reopenedTasks
            .getByRole("img", { name: /^[AB] task screenshot$/ })
            .count(),
          0,
        );
      } finally {
        await app?.close();
        await browser?.close();
      }
      assert.equal(git("status", "--porcelain").toString(), "");
    } finally {
      await service?.shutdown();
      service?.store.db.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
