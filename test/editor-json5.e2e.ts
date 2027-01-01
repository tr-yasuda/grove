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

const path = "options.json5";
const original =
  "\uFEFF{\r\n  // 設定\r\n  title: 'store',\r\n  count: @,\r\n  rate: +.5,\r\n  mask: 0x10,\r\n}\r\n";
const screenshots = process.env.GROVE_JSON5_SCREENSHOTS;
test("JSON5 の問題から不正な値へ移り、修正を保存しても BOM・コメント・改行を保つ", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-json5-editor-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  const requests = editorRequests(service.api);
  try {
    await mkdir(repository);
    await writeFile(
      join(repository, ".gitattributes"),
      "options.json5 -text\n",
    );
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
        const session = await service.api.create(repository, `JSON5 ${locale}`);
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
        const issues = page.getByTestId("issues");
        if (!(await issues.isVisible())) await toggle.click();
        await issues.click();
        if ((await toggle.getAttribute("aria-expanded")) === "true")
          await toggle.click();
        const panel = page.getByRole("region", {
          name: label("問題", "Problems"),
        });
        const problem = panel.getByRole("button").filter({ hasText: "JSON5" });
        await problem.waitFor();
        assert.match(await problem.innerText(), /4:10/);
        assert.ok(
          (await problem.innerText()).includes(
            label("「@」", "invalid character"),
          ),
        );
        if (screenshots)
          await page.screenshot({
            path: screenshots + "-issue-" + locale + ".png",
          });
        await problem.click();
        await page.waitForFunction(
          () => !!document.activeElement?.closest(".gc-file-host"),
        );
        await page.keyboard.press("Shift+ArrowRight");
        await page.keyboard.insertText("42");
        const corrected = pane
          .locator(".view-line")
          .filter({ hasText: /count:\s*42,/ });
        await corrected.waitFor();
        await problem.waitFor({ state: "hidden" });
        await page.keyboard.press("Control+z");
        await problem.waitFor();
        await problem.click();
        await page.keyboard.press("Shift+ArrowRight");
        await page.keyboard.insertText("42");
        await corrected.waitFor();
        await problem.waitFor({ state: "hidden" });
        assert.equal(await readFile(join(session.cwd, path), "utf8"), original);
        await page.keyboard.press("Control+s");
        await page
          .getByText(label("保存済み", "Saved"), { exact: true })
          .waitFor();
        assert.equal(
          await readFile(join(session.cwd, path), "utf8"),
          original.replace("@", "42"),
        );
        if (screenshots)
          await page.screenshot({
            path: screenshots + "-fixed-" + locale + ".png",
          });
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
