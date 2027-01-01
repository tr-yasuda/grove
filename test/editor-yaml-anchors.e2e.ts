import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { editorRequests } from "./fixtures/editorRequests.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const path = "build.yml";
const original =
  "\uFEFFdefaults: &shared blue\r\na: *shared\r\nb: *shared\r\nc: *shared\r\nother: &unused 42\r\n---\r\nx: *shared\r\n";
const screenshots = process.env.GROVE_YAML_SCREENSHOTS;
test("編集中の YAML で同名アンカーの再定義と文書の境界を区別して参照先に移動する", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-yaml-anchors-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  const requests = editorRequests(service.api);
  try {
    await mkdir(repository);
    await writeFile(join(repository, ".gitattributes"), "build.yml -text\n");
    await writeFile(join(repository, path), original);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const browser = await launchChromium();
    try {
      for (const locale of ["ja", "en"]) {
        const label = (ja: string, en: string) => (locale === "ja" ? ja : en);
        const session = await service.api.create(repository, `YAML ${locale}`);
        const page = await browser.newPage({
          viewport: { width: locale === "ja" ? 1280 : 390, height: 670 },
        });
        page.setDefaultTimeout(6_000);
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.exposeFunction("invoke", requests.invoke);
        await page.addInitScript(
          ({ id, path, locale }) => {
            localStorage.setItem("grove.locale", locale);
            localStorage.setItem("current", JSON.stringify(id));
            localStorage.setItem("editing", "true");
            localStorage.setItem("selected", JSON.stringify(path));
            Reflect.set(window, "grove", {
              invoke: Reflect.get(window, "invoke"),
              on: () => () => {},
            });
          },
          { id: session.id, path, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const pane = page.locator('.gc-file-host[aria-busy="false"]');
        await pane.locator(".view-line").first().click();
        const toggle = page.getByRole("button", {
          name: label("このファイルの操作", "Actions for this file"),
          exact: true,
        });
        const open = async () => {
          const name = label("YAML アンカー", "YAML anchors");
          const button = page.getByRole("button", { name, exact: true });
          if (!(await button.isVisible())) await toggle.click();
          await button.click();
          const dialog = page.getByRole("dialog", { name });
          await dialog.getByRole("combobox").waitFor();
          return dialog;
        };
        await page.keyboard.press("Control+Home");
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
        await page.keyboard.insertText("local: &shared red");
        await page.keyboard.press("Enter");
        await page.keyboard.press("End");
        const dialog = await open();
        const definition = dialog
          .getByRole("button")
          .filter({ hasText: "local:" });
        await definition.waitFor();
        assert(
          await dialog
            .getByRole("combobox")
            .evaluate((select: HTMLSelectElement) => {
              const context = document
                .createElement("canvas")
                .getContext("2d")!;
              context.font = getComputedStyle(select).font;
              return (
                context.measureText(select.selectedOptions[0].text).width <
                select.clientWidth
              );
            }),
          "関連項目の選択肢が表示幅に収まる",
        );
        assert.equal(await dialog.getByText(/defaults:/).count(), 0);
        await dialog.getByText(/c: \*shared/).waitFor();
        if (screenshots)
          await page.screenshot({
            path: screenshots + "-related-" + locale + ".png",
          });
        await definition.click();
        await page.waitForFunction(
          () => !!document.activeElement?.closest(".gc-file-host"),
        );
        await page.keyboard.insertText("&fresh");
        await pane
          .locator(".view-line")
          .filter({ hasText: /local:\s*&fresh\s*red/ })
          .waitFor();
        await page.keyboard.press("Control+z");
        await page.keyboard.press("Control+Home");
        await open();
        await dialog
          .getByRole("button")
          .filter({ hasText: label("未解決", "Unresolved") })
          .filter({ hasText: "x:" })
          .waitFor();
        await dialog
          .getByRole("button")
          .filter({ hasText: label("未使用", "Unused") })
          .filter({ hasText: "other:" })
          .waitFor();
        if (screenshots)
          await page.screenshot({
            path: screenshots + "-all-" + locale + ".png",
          });
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await page.waitForFunction(
          () => !!document.activeElement?.closest(".gc-file-host"),
        );
        await page.keyboard.press("Control+End");
        await page.keyboard.insertText(
          "---\nbase: &pool one\n" +
            Array.from(
              { length: 120 },
              (_, i) => "copy" + i + ": *pool\n",
            ).join(""),
        );
        await page.keyboard.press("Control+Home");
        await open();
        await dialog.getByRole("searchbox").fill("pool");
        const rows = dialog.getByRole("list");
        await rows.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
        assert(await rows.evaluate((element) => element.scrollTop > 0));
        await dialog
          .getByRole("button", { name: label("次のページ", "Next page") })
          .click();
        await rows.getByText(/copy39:/).waitFor();
        assert.equal(await rows.evaluate((element) => element.scrollTop), 0);
        if (screenshots)
          await page.screenshot({
            path: screenshots + "-page-" + locale + ".png",
          });
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await page.waitForFunction(
          () => !!document.activeElement?.closest(".gc-file-host"),
        );
        await page.keyboard.press("Control+End");
        await page.keyboard.insertText(
          "long: [" + " ".repeat(10100) + "*pool]\n",
        );
        await page.keyboard.press("Control+Home");
        await open();
        await dialog.getByRole("combobox").selectOption("reference");
        await dialog.getByRole("searchbox").fill("pool");
        for (let pageNumber = 1; pageNumber <= 3; pageNumber++)
          await dialog
            .getByRole("button", { name: label("次のページ", "Next page") })
            .click();
        await dialog.getByRole("button").filter({ hasText: "*pool" }).click();
        await page.locator("mark").filter({ hasText: "*pool" }).waitFor();
        if (screenshots)
          await page.screenshot({
            path: screenshots + "-long-" + locale + ".png",
          });
        assert.equal(await readFile(join(session.cwd, path), "utf8"), original);
        assert.equal(await readFile(join(repository, path), "utf8"), original);
        assert.deepEqual(errors, []);
        await page.close();
      }
    } finally {
      await browser.close();
    }
  } finally {
    await requests.drain();
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
