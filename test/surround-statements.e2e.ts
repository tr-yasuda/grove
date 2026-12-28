import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const path = "report.ts";
const original =
  'export function report(ready: boolean) {\n  console.log("start");\n  console.log("next");\n}\n';

test("選択した文の差分を確認し、編集中のファイルだけに反映して元に戻す", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-surround-browser-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  try {
    await mkdir(repository);
    await writeFile(join(repository, path), original);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const browser = await launchChromium();
    try {
      for (const locale of ["ja", "en"]) {
        const ja = locale === "ja";
        const session = await service.api.create(repository, `Wrap ${locale}`);
        const page = await browser.newPage({
          viewport: { width: ja ? 1360 : 1020, height: 760 },
        });
        page.setDefaultTimeout(8_000);
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.exposeFunction(
          "invoke",
          (operation: string, ...args: unknown[]) => {
            if (operation === "setDialogLanguage") return;
            assert(Object.hasOwn(service.api, operation), operation);
            const handler: unknown = Reflect.get(service.api, operation);
            assert(typeof handler === "function", operation);
            return Reflect.apply(handler, service.api, args) as unknown;
          },
        );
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
        await page.keyboard.press("Control+Home");
        await page.keyboard.insertText("// pending edit\n");
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Shift+End");

        const actionTitle = ja ? "選択範囲を囲む" : "Wrap selection";
        const action = page.getByRole("button", {
          name: actionTitle,
          exact: true,
        });
        await action.focus();
        await page.keyboard.press("Enter");
        const dialog = page.getByRole("dialog", {
          name: actionTitle,
          exact: true,
        });
        const review = dialog.getByRole("button", {
          name: ja ? "差分を確認" : "Review changes",
        });
        if (ja) {
          const input = dialog.getByRole("textbox", { name: "条件式" });
          await input.fill("ready");
          await input.dispatchEvent("compositionstart");
          await review.dispatchEvent("click");
          await input.waitFor();
          await input.dispatchEvent("compositionend");
        } else {
          await dialog
            .getByRole("combobox", { name: "Wrap with" })
            .selectOption("finally");
          await dialog
            .getByRole("textbox", { name: "Cleanup" })
            .fill("release();");
        }
        await review.click();
        const preview = page.getByRole("dialog", {
          name: ja ? "囲み込みの差分" : "Wrap selection preview",
        });
        const apply = preview.getByRole("button", {
          name: ja ? "適用" : "Apply",
          exact: true,
        });
        await preview.locator('[aria-busy="false"]').waitFor();
        assert.equal(await readFile(join(session.cwd, path), "utf8"), original);
        const screenshot = process.env.GROVE_SURROUND_SCREENSHOTS;
        if (screenshot)
          await page.screenshot({ path: `${screenshot}-${locale}.png` });
        await apply.click();
        await preview.waitFor({ state: "hidden" });
        const wrapper = ja ? "if" : "finally";
        await pane.locator(".view-line").filter({ hasText: wrapper }).waitFor();
        assert.equal(await readFile(join(session.cwd, path), "utf8"), original);
        await page.waitForFunction(
          () => !!document.activeElement?.closest(".gc-file-host"),
        );
        await page.keyboard.press("Control+z");
        await pane
          .locator(".view-line")
          .filter({ hasText: wrapper })
          .waitFor({ state: "hidden" });
        await pane
          .locator(".view-line")
          .filter({ hasText: /pending\s+edit/ })
          .waitFor();
        await page.keyboard.press("Control+s");
        await page
          .getByText(ja ? "保存済み" : "Saved", { exact: true })
          .waitFor();
        assert.equal(
          await readFile(join(session.cwd, path), "utf8"),
          "// pending edit\n" + original,
        );
        assert.equal(await readFile(join(repository, path), "utf8"), original);
        assert.deepEqual(errors, []);
        await page.close();
      }
    } finally {
      await browser.close();
    }
  } finally {
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
