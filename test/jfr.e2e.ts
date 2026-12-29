import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { recordJavaExecution } from "./fixtures/jfrRecording.ts";

const javaModules = spawnSync("java", ["--list-modules"], {
  encoding: "utf8",
  timeout: 3_000,
});
const jdkVersion = /^jdk\.compiler@(\d+)/m.exec(javaModules.stdout ?? "")?.[1];
const jfrAvailable =
  process.platform !== "win32" &&
  javaModules.status === 0 &&
  Number(jdkVersion) >= 17 &&
  /^jdk\.jfr@/m.test(javaModules.stdout) &&
  spawnSync("jfr", ["version"], { timeout: 3_000 }).status === 0;

test(
  "Chromium で JFR の行別サンプル、日英表示、キーボード操作、空の記録と破損を確認する",
  { skip: jfrAvailable ? false : "JDK 17 以降の Flight Recorder が必要です。" },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "grove-jfr-browser-"));
    const repository = join(root, "repo");
    process.env.ADE_WORKTREES = join(root, "trees");
    const service = new Service(join(root, "profile.sqlite"), () => {});
    const screenshots = process.env.GROVE_JFR_SCREENSHOTS;
    const methods = "execution.jfr";
    const empty = "without-samples.jfr";
    const invalid = "damaged.jfr";
    const dist = fileURLToPath(new URL("../dist/", import.meta.url));

    try {
      mkdirSync(repository);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      writeFileSync(join(repository, "notes.txt"), "記録時の作業メモ\n");
      recordJavaExecution(root, join(repository, methods));
      recordJavaExecution(root, join(repository, empty), "empty");
      writeFileSync(
        join(repository, invalid),
        readFileSync(join(repository, methods)).subarray(0, 57),
      );
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "JFR recordings");
      const session = await service.api.create(repository, "JFR の作業ツリー");
      const browser = await launchChromium();
      const pageErrors: string[] = [];

      async function open(page: Page, locale: "ja" | "en", appRoot = dist) {
        page.setDefaultTimeout(15_000);
        page.on("pageerror", (error) => pageErrors.push(error.message));
        await page.exposeFunction(
          "backend",
          (method: string, ...args: unknown[]) =>
            dispatchDesktopRequest(
              {
                ...service.api,
                choose: async () => undefined,
                pluginCatalog: async () => "",
                flushDraftStorage: () => {},
                reloadRenderer: async () => {},
                setDialogLanguage: () => {},
                terminal: async () => {},
                input: () => {},
                terminalDrained: () => {},
              },
              method,
              args,
            ),
        );
        await page.addInitScript(
          ({ id, locale }) => {
            localStorage.setItem("current", JSON.stringify(id));
            localStorage.setItem("editing", "true");
            localStorage.setItem("grove.locale", locale);
            window.grove = {
              invoke: (method, ...args) =>
                Reflect.apply(Reflect.get(window, "backend"), window, [
                  method,
                  ...args,
                ]),
              on: () => () => {},
            };
          },
          { id: session.id, locale },
        );
        await page.goto(pathToFileURL(join(appRoot, "index.html")).href);
      }

      try {
        const ja = await browser.newPage({
          viewport: { width: 1440, height: 900 },
        });
        await open(ja, "ja");
        await ja.getByTitle(methods, { exact: true }).click();
        const japanese = ja.getByRole("region", { name: "JFR プロファイル" });
        const analyze = japanese.getByRole("button", {
          name: "分析する",
          exact: true,
        });
        await analyze.press("Enter");
        await japanese
          .getByRole("rowheader", { name: /^GrooveProfileFixture.loop/ })
          .waitFor();
        await japanese.getByText("実行サンプル", { exact: true }).waitFor();
        assert.equal(
          await japanese
            .getByLabel("記録の内訳")
            .evaluate(
              (totals) =>
                getComputedStyle(totals).gridTemplateColumns.split(" ").length,
            ),
          4,
        );
        assert.equal(
          await ja.evaluate(() => document.activeElement?.textContent?.trim()),
          "再分析する",
        );
        assert(!(await japanese.innerText()).includes("synthetic-private"));
        if (screenshots)
          await ja.screenshot({ path: `${screenshots}-ja-methods.png` });
        const japaneseSearch = japanese.getByRole("searchbox", {
          name: "メソッドを検索",
        });
        await japaneseSearch.fill("profilefixture.loop");
        const japaneseMethod = japanese.getByRole("button", {
          name: /^GrooveProfileFixture\.loop/,
        });
        const signature = japanese
          .getByRole("rowheader", { name: /^GrooveProfileFixture\.loop/ })
          .locator("code");
        await signature.scrollIntoViewIfNeeded();
        const { start, end } = await signature.evaluate((code) => {
          const methodName = code.firstChild;
          const descriptor = code.lastElementChild?.firstChild;
          if (!(methodName instanceof Text) || !(descriptor instanceof Text))
            throw Error("メソッド名と記述子が表示されていません。");
          const range = document.createRange();
          range.setStart(methodName, 0);
          range.setEnd(methodName, 1);
          const first = range.getBoundingClientRect();
          range.setStart(descriptor, descriptor.length - 1);
          range.setEnd(descriptor, descriptor.length);
          const last = range.getBoundingClientRect();
          return {
            start: { x: first.left + 1, y: first.top + first.height / 2 },
            end: { x: last.right - 1, y: last.top + last.height / 2 },
          };
        });
        await ja.mouse.move(start.x, start.y);
        await ja.mouse.down();
        await ja.mouse.move(end.x, end.y, { steps: 12 });
        await ja.mouse.up();
        const selectedSignature = await ja.evaluate(() =>
          window.getSelection()?.toString(),
        );
        assert.equal(selectedSignature, "GrooveProfileFixture.loop(I)V");
        assert.equal(
          await japaneseMethod.getAttribute("aria-expanded"),
          "false",
        );
        await ja.keyboard.press("Control+c");
        await japaneseSearch.focus();
        await ja.keyboard.press("Control+a");
        await ja.keyboard.press("Control+v");
        assert.equal(await japaneseSearch.inputValue(), selectedSignature);

        await japaneseMethod.press("Enter");
        const japaneseLines = japanese.getByRole("table", {
          name: "採取行",
          exact: true,
        });
        await japaneseLines
          .getByRole("rowheader", { name: /^\d+$/ })
          .first()
          .waitFor();
        assert.equal(
          await japaneseMethod.getAttribute("aria-expanded"),
          "true",
        );
        assert.equal(
          await japaneseMethod.evaluate(
            (button) => document.activeElement === button,
          ),
          true,
        );
        assert.match(await japaneseLines.innerText(), /\d+(?:\.\d+)?%/);
        assert.equal(
          await japanese
            .getByRole("rowheader", { name: /^GrooveProfileFixture\.busy/ })
            .count(),
          0,
        );
        if (screenshots)
          await ja.screenshot({ path: `${screenshots}-ja-lines.png` });
        await japanese
          .getByRole("button", { name: /^呼び出し経路/ })
          .press("Enter");
        const firstPath = japanese.locator("details summary").first();
        await firstPath.press("Enter");
        assert.equal(
          await firstPath.evaluate(
            (summary) => summary.closest("details")?.open,
          ),
          true,
        );
        if (screenshots)
          await ja.screenshot({ path: `${screenshots}-ja-paths.png` });

        const en = await browser.newPage({
          viewport: { width: 860, height: 740 },
        });
        await open(en, "en");
        const refresh = en
          .locator("aside > .tabs")
          .getByTitle("Refresh changes");
        await refresh.waitFor();
        assert.equal(
          await refresh.evaluate((button) => {
            const control = button.getBoundingClientRect();
            const tabs = button.parentElement?.getBoundingClientRect();
            return (
              !!tabs && control.left >= tabs.left && control.right <= tabs.right
            );
          }),
          true,
        );
        await en.setViewportSize({ width: 760, height: 740 });
        const top = en.locator("main > header");
        const clippedControls = await top.evaluate((toolbar) => {
          const area = toolbar.getBoundingClientRect();
          return [...toolbar.querySelectorAll("button")].flatMap((button) => {
            const bounds = button.getBoundingClientRect();
            return bounds.left < area.left ||
              bounds.right > area.right ||
              bounds.top < area.top ||
              bounds.bottom > area.bottom
              ? [
                  button.getAttribute("aria-label") ??
                    button.title ??
                    button.textContent,
                ]
              : [];
          });
        });
        assert.deepEqual(clippedControls, []);
        const jfrEntry = top.getByRole("button", {
          name: "Open JFR recording",
          exact: true,
          disabled: false,
        });
        await jfrEntry.press("Enter");
        const externalDialog = en.getByRole("dialog", {
          name: "Open JFR recording",
        });
        await externalDialog
          .getByRole("button", { name: "Close JFR" })
          .press("Enter");
        await externalDialog.waitFor({ state: "hidden" });
        assert.equal(
          await jfrEntry.evaluate(
            (button) => document.activeElement === button,
          ),
          true,
        );

        const commandEntry = top.getByTitle("Command palette");
        await commandEntry.press("Enter");
        const commands = en.getByRole("dialog", { name: "Command palette" });
        await commands.getByRole("combobox").fill("JFR");
        await commands
          .getByRole("option", { name: /Open JFR recording/ })
          .click();
        await externalDialog.getByRole("button", { name: "Close JFR" }).click();
        await externalDialog.waitFor({ state: "hidden" });
        assert.equal(
          await commandEntry.evaluate(
            (button) => document.activeElement === button,
          ),
          true,
        );

        await en.getByTitle(methods, { exact: true }).click();
        const english = en.getByRole("region", { name: "JFR profile" });
        await english
          .getByRole("button", { name: "Analyze", exact: true })
          .click();
        const englishSearch = english.getByRole("searchbox", {
          name: "Search methods",
        });
        await englishSearch.fill("(I)V");
        const englishMethod = english.getByRole("button", {
          name: /^Sampled lines for GrooveProfileFixture\.loop/,
        });
        await en.setViewportSize({ width: 760, height: 620 });
        await englishMethod.press("Enter");
        const englishLines = english.getByRole("table", {
          name: "Sampled lines",
          exact: true,
        });
        await englishLines
          .getByRole("columnheader", { name: "Share" })
          .waitFor();
        assert.match(await englishLines.innerText(), /\d+(?:\.\d+)?%/);
        const pane = await english.boundingBox();
        const footer = await en.locator("footer.bar").boundingBox();
        const methodBounds = await englishMethod.boundingBox();
        const firstSample = await englishLines
          .getByRole("rowheader", { name: /^\d+$/ })
          .first()
          .boundingBox();
        assert(pane && footer && methodBounds && firstSample);
        assert(
          methodBounds.y >= pane.y,
          "The selected method is above the panel",
        );
        assert(
          firstSample.y + firstSample.height <=
            Math.min(pane.y + pane.height, footer.y),
          "The first sampled line is below the panel",
        );
        assert.equal(
          await englishLines.evaluate((table) => {
            const pane = table.closest("section");
            return (
              !!pane &&
              table.getBoundingClientRect().right <=
                pane.getBoundingClientRect().right
            );
          }),
          true,
        );
        if (screenshots)
          await en.screenshot({ path: `${screenshots}-en-lines.png` });
        await english.getByRole("button", { name: /^Threads/ }).press("Enter");
        await english
          .getByRole("rowheader", { name: /^Thread #/ })
          .first()
          .waitFor();
        assert.equal(
          await english
            .getByLabel("Recording totals")
            .evaluate(
              (totals) =>
                getComputedStyle(totals).gridTemplateColumns.split(" ").length,
            ),
          2,
        );
        if (screenshots)
          await en.screenshot({ path: `${screenshots}-en-narrow.png` });

        await en.getByTitle(empty, { exact: true }).click();
        await english
          .getByRole("button", { name: "Analyze", exact: true })
          .click();
        await english
          .getByRole("status")
          .filter({ hasText: /No supported jdk.ExecutionSample/ })
          .waitFor();
        assert.equal(await english.getByRole("table").count(), 0);
        await en.getByTitle(invalid, { exact: true }).click();
        await english
          .getByRole("button", { name: "Analyze", exact: true })
          .click();
        await english
          .getByRole("alert")
          .filter({ hasText: "Could not read the JFR recording" })
          .waitFor();
        assert.equal(await english.getByRole("table").count(), 0);
        if (screenshots)
          await en.screenshot({ path: `${screenshots}-en-invalid.png` });
        const brokenApp = join(root, "missing-jfr-view");
        const [viewChunk, ...unexpectedChunks] = readdirSync(
          join(dist, "assets"),
        ).filter((file) => /^JfrInspector-.+\.js$/.test(file));
        assert(viewChunk);
        assert.equal(unexpectedChunks.length, 0);
        cpSync(dist, brokenApp, {
          recursive: true,
          filter: (source) => basename(source) !== viewChunk,
        });
        const missingWorktreeView = await browser.newPage();
        await open(missingWorktreeView, "ja", brokenApp);
        await missingWorktreeView.getByTitle(methods, { exact: true }).click();
        const loadError = "JFR の画面を読み込めませんでした";
        await missingWorktreeView
          .getByRole("alert")
          .filter({ hasText: loadError })
          .waitFor();
        await missingWorktreeView
          .getByTitle("notes.txt", { exact: true })
          .click();
        await missingWorktreeView
          .locator(".monaco-editor .view-lines")
          .filter({ hasText: "記録時の作業メモ" })
          .waitFor();

        const missingExternalView = await browser.newPage();
        await open(missingExternalView, "ja", brokenApp);
        const openDialog = missingExternalView
          .locator("main > header")
          .getByRole("button", {
            name: "JFR 記録を開く",
            exact: true,
          });
        await openDialog.click();
        const brokenDialog = missingExternalView.getByRole("dialog", {
          name: "JFR 記録を開く",
        });
        await brokenDialog
          .getByRole("alert")
          .filter({ hasText: loadError })
          .waitFor();
        await brokenDialog
          .getByRole("button", { name: "JFR を閉じる" })
          .click();
        await brokenDialog.waitFor({ state: "hidden" });
        assert.equal(
          await openDialog.evaluate(
            (button) => document.activeElement === button,
          ),
          true,
        );
        assert.deepEqual(pageErrors, []);
      } finally {
        await browser.close();
      }
    } finally {
      await service.shutdown();
      service.store.db.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
