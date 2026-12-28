import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { browserSignal } from "./browserSignal.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const operationTimeoutMs = 8_000;

const scratch = mkdtempSync(join(tmpdir(), "grove-bundles-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repo = join(scratch, "repo");
const basePath = "src/messages.properties";
const targetPath = "src/messages_fr.properties";
const baseText = "welcome=Welcome\nfallback=Base fallback\nempty=Base empty\n";
const french = "# Français\nwelcome=Bienvenue\n";
const screenshots = process.env.GROVE_BUNDLE_SCREENSHOTS;
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();
try {
  mkdirSync(join(repo, "src"), { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, basePath), baseText);
  writeFileSync(join(repo, targetPath), french);
  writeFileSync(
    join(repo, "src/messages_zh_TW.properties"),
    "welcome=台灣\nempty=\nextra=只在台灣\n",
  );
  writeFileSync(
    join(repo, "src/messages_zh_Hant.properties"),
    "welcome=繁體中文\nwelcome=繁體\n",
  );
  writeFileSync(
    join(repo, "src/messages_de.properties"),
    Buffer.from("welcome=Gruß\n", "latin1"),
  );
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const east = await service.api.create(repo, "東の作業");
  const west = await service.api.create(repo, "西の作業");
  writeFileSync(join(west.cwd, targetPath), "welcome=Session west\n");
  const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
    ...service.api,
    resourceBundle: async (id, request) => {
      if (id !== east.id || !waitForFirstReport)
        return service.api.resourceBundle(id, request);
      waitForFirstReport = false;
      firstReportStarted.resolve();
      await resumeFirstReport.promise;
      try {
        const result = await service.api.resourceBundle(id, request);
        assert("rows" in result);
        assert.equal(
          result.rows.find((row) => row.key === "welcome")?.base?.value,
          "Welcome after review",
        );
        firstReportReturned.resolve();
        return result;
      } catch (error) {
        return firstReportReturned.fail(error);
      }
    },
    choose: async () => undefined,
    terminal: async () => {},
    input: () => {},
    terminalDrained: () => {},
    flushDraftStorage: () => {},
    reloadRenderer: async () => {},
    setDialogLanguage: () => {},
    pluginCatalog: async () => "",
  };
  const errors: string[] = [];
  let waitForFirstReport = false;
  const firstReportStarted = browserSignal(
    "東の作業の翻訳比較要求",
    operationTimeoutMs,
  );
  const firstReportReturned = browserSignal(
    "東の作業の翻訳比較の応答",
    operationTimeoutMs,
  );
  const resumeFirstReport = deferred<void>();
  let changeLiveFileDuringReview: string | undefined;
  async function openPage(
    locale: "ja" | "en",
    editing: boolean,
    path = basePath,
  ) {
    const page = await browser.newPage({
      viewport: { width: locale === "ja" ? 1360 : 700, height: 820 },
    });
    page.setDefaultTimeout(operationTimeoutMs);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.exposeFunction(
      "invoke",
      async (method: string, ...args: unknown[]) => {
        if (method === "resourceBundle" && changeLiveFileDuringReview) {
          const changedFile = changeLiveFileDuringReview;
          changeLiveFileDuringReview = undefined;
          writeFileSync(
            join(east.cwd, changedFile),
            "welcome=Live file was edited afterward\n",
          );
        }
        try {
          return await dispatchDesktopRequest(handlers, method, args);
        } catch (error) {
          if (method === "resourceBundle" && waitForFirstReport)
            firstReportStarted.fail(error);
          throw error;
        }
      },
    );
    await page.addInitScript(
      ({ locale, editing, session, path }) => {
        if (localStorage.getItem("current") === null) {
          localStorage.setItem("grove.locale", locale);
          localStorage.setItem("current", JSON.stringify(session));
          localStorage.setItem("editing", JSON.stringify(editing));
          localStorage.setItem("selected", JSON.stringify(path));
        }
        window.grove = {
          invoke: async (method, ...args) => {
            const reply = await window.invoke(method, ...args);
            if (method === "resourceBundle")
              document.body.dataset.bundleReply = String(args[0]);
            return reply;
          },
          on: () => () => {},
        };
      },
      { locale, editing, session: east.id, path },
    );
    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    return page;
  }

  const page = await openPage("ja", true);
  const editor = page.locator('.gc-file-host[aria-busy="false"]');
  await editor.waitFor();
  const launcher = page.getByRole("button", { name: "翻訳差分", exact: true });
  const dialog = page.getByRole("dialog", { name: "翻訳差分", exact: true });
  const welcome = dialog.getByRole("row", { name: /welcome/ });
  const locale = dialog.getByRole("combobox", {
    name: "ロケール",
    exact: true,
  });
  const frenchDefinition = welcome.getByRole("button", {
    name: /messages_fr\.properties.*2/,
  });
  await launcher.click();
  await locale.selectOption("fr");
  await welcome.getByText("Welcome", { exact: true }).waitFor();
  await welcome.getByText("Bienvenue", { exact: true }).waitFor();
  await frenchDefinition.click();
  await dialog.waitFor({ state: "hidden" });
  await editor.locator(":focus").first().waitFor({ state: "attached" });
  await page.keyboard.insertText("translated-");
  await editor
    .getByText("translated-welcome=Bienvenue", { exact: true })
    .waitFor();

  await launcher.click();
  await welcome
    .getByRole("button", { name: /messages\.properties.*1/ })
    .click();
  await dialog
    .getByRole("alert")
    .filter({ hasText: /編集中のファイルを保存/ })
    .waitFor();
  await page.keyboard.press("Escape");
  await editor
    .getByText("translated-welcome=Bienvenue", { exact: true })
    .waitFor();
  assert.equal(readFileSync(join(east.cwd, targetPath), "utf8"), french);
  await editor
    .getByText("translated-welcome=Bienvenue", { exact: true })
    .click();
  await page.keyboard.press("Control+z");
  await editor.getByText("welcome=Bienvenue", { exact: true }).waitFor();

  await launcher.click();
  await welcome.getByText("Welcome", { exact: true }).waitFor();
  writeFileSync(
    join(east.cwd, basePath),
    baseText.replace("Welcome", "Welcome after review"),
  );
  await welcome
    .getByRole("button", { name: /messages\.properties.*1/ })
    .click();
  await dialog
    .getByRole("alert")
    .filter({ hasText: /ファイルが変更されたか/ })
    .waitFor();
  await dialog.getByRole("button", { name: "再読み込み", exact: true }).click();
  await welcome.getByText("Welcome after review", { exact: true }).waitFor();

  await locale.selectOption("zh_TW");
  await welcome.getByText("繁體", { exact: true }).waitFor();
  await welcome.getByText("台灣", { exact: true }).waitFor();
  await welcome.getByText("重複 2 件").waitFor();
  await dialog.getByText("訳なし・基準文を使用", { exact: true }).waitFor();
  await dialog.getByText("空値", { exact: true }).waitFor();
  await dialog.getByText("ロケール側のみ", { exact: true }).waitFor();
  if (screenshots) await page.screenshot({ path: `${screenshots}-ja.png` });

  await locale.selectOption("de");
  await welcome.getByText("Gruß", { exact: true }).waitFor();
  await welcome
    .getByRole("button", { name: /messages_de\.properties.*1/ })
    .click();
  const source = dialog.getByRole("region", { name: "定義行" });
  await source.getByText("welcome=Gruß", { exact: true }).waitFor();
  await source.getByText(/iso-8859-1/).waitFor();
  await page.keyboard.press("Escape");
  await launcher.click();
  await welcome
    .getByRole("button", { name: /messages\.properties.*1/ })
    .click();
  await dialog.waitFor({ state: "hidden" });
  await launcher.click();
  await locale.selectOption("fr");
  await welcome.getByText("Bienvenue", { exact: true }).waitFor();
  rmSync(join(east.cwd, targetPath));
  await dialog.getByRole("button", { name: "再読み込み", exact: true }).click();
  await dialog.getByText(/fr のファイルが比較先にありません/).waitFor();
  assert.equal(await locale.inputValue(), "fr");
  await welcome.getByText("訳なし・基準文を使用", { exact: true }).waitFor();
  writeFileSync(join(east.cwd, targetPath), french);
  await page.keyboard.press("Escape");

  try {
    waitForFirstReport = true;
    await launcher.click();
    await firstReportStarted.wait();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: /西の作業/ }).click();
    await page.getByRole("button", { name: "ファイル", exact: true }).click();
    const folder = page.getByRole("button", {
      name: "フォルダー src/",
      exact: true,
    });
    await folder.click();
    await page.getByRole("button", { name: targetPath, exact: true }).click();
    await editor.getByText("welcome=Session west", { exact: true }).waitFor();
    await launcher.click();
    await welcome.getByText("Session west", { exact: true }).waitFor();
  } finally {
    resumeFirstReport.resolve();
  }
  await firstReportReturned.wait();
  await page.locator(`body[data-bundle-reply="${east.id}"]`).waitFor();
  await welcome.getByText("Session west", { exact: true }).waitFor();
  assert.equal(await welcome.getByText("Gruß", { exact: true }).count(), 0);
  await page.close();

  const moved = join(east.cwd, "locales");
  renameSync(join(east.cwd, "src"), moved);
  for (const name of readdirSync(moved)) {
    const next =
      name === "messages_de.properties"
        ? "terms_it.properties"
        : name.replace(/^messages/, "terms");
    renameSync(join(moved, name), join(moved, next));
  }
  const reviewPath = "locales/terms_it.properties";
  const english = await openPage("en", false, reviewPath);
  changeLiveFileDuringReview = "locales/terms_fr.properties";
  const englishTitle = "Translation comparison";
  await english
    .getByRole("button", { name: englishTitle, exact: true })
    .click();
  const review = english.getByRole("dialog", { name: englishTitle });
  await review
    .getByRole("combobox", { name: "Locale", exact: true })
    .selectOption("fr");
  await review.getByRole("checkbox", { name: /Base text changed/ }).check();
  const changed = review.getByRole("row", { name: /welcome/ });
  await changed
    .getByText("Base text changed, translation stayed the same", {
      exact: true,
    })
    .waitFor();
  await changed.getByText("Bienvenue", { exact: true }).waitFor();
  assert.equal(await review.getByRole("row").count(), 2);
  if (screenshots) await english.screenshot({ path: `${screenshots}-en.png` });
  await changed
    .getByRole("button", { name: /terms_fr\.properties.*2/ })
    .click();
  await review
    .getByRole("region", { name: "Definition line" })
    .getByText("welcome=Bienvenue", { exact: true })
    .waitFor();
  assert.equal(
    readFileSync(join(west.cwd, targetPath), "utf8"),
    "welcome=Session west\n",
  );
  const eastSnapshot = await service.api.inspect(east.id);
  await assert.rejects(
    service.api.resourceBundle(west.id, {
      path: targetPath,
      review: { base: west.base, target: eastSnapshot.rev },
    }),
    /このセッションのチェックポイントではありません/,
  );
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  rmSync(scratch, { recursive: true, force: true });
}
