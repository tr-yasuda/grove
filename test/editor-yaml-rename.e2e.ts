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

const path = "build.yaml";
const pending = "# 未保存のメモ 🐿\r\n";

function yamlWithAnchor(name: string, draft = "") {
  return [
    "\uFEFF" + draft + "kept: &taken green",
    `target: &${name} blue`,
    `picked: *${name}`,
    "preserved: *taken",
    "second: &base yellow",
    "other: *base",
    'quoted: "*base" # &base',
    "---",
    "elsewhere: &base red",
    "copy: *base",
    "",
  ].join("\r\n");
}

test("編集中の YAML で選んだアンカーを改名し、参照先を保って一度で取り消せる", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-yaml-rename-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  const requests = editorRequests(service.api);
  const original = yamlWithAnchor("base");
  const screenshots = process.env.GROVE_RENAME_SCREENSHOTS;
  try {
    await mkdir(repository);
    await writeFile(join(repository, ".gitattributes"), "build.yaml -text\n");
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
        const file = join(session.cwd, path);
        const page = await browser.newPage({
          viewport: { width: locale === "ja" ? 390 : 1280, height: 720 },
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
        const lines = pane.locator(".view-line");
        await lines.first().click();
        await page.keyboard.press("Control+Home");
        await page.keyboard.insertText(pending);
        await page.keyboard.press("Control+Home");
        for (let line = 0; line < 3; line++)
          await page.keyboard.press("ArrowDown");
        await page.keyboard.press("End");
        for (let character = 0; character < "base".length; character++)
          await page.keyboard.press("Shift+ArrowLeft");

        const rename = label("YAML アンカー名を変更", "Rename YAML anchor");
        if (locale === "ja") {
          await page.keyboard.press("F2");
        } else {
          await page
            .getByRole("button", { name: "Actions for this file", exact: true })
            .click();
          await page
            .getByRole("searchbox", { name: "Search file actions" })
            .fill("YAML アンカー名を変更");
          await page.getByRole("button", { name: rename, exact: true }).click();
        }

        const dialog = page.getByRole("dialog", { name: rename, exact: true });
        const name = dialog.getByRole("textbox", {
          name: label("新しい名前", "New name"),
        });
        const showPreview = dialog.getByRole("button", {
          name: label("差分を確認", "Preview changes"),
          exact: true,
        });
        assert.equal(await name.inputValue(), "base");
        if (screenshots)
          await page.screenshot({ path: `${screenshots}-${locale}-name.png` });
        await name.fill("taken");
        await showPreview.click();
        await dialog.getByRole("alert").waitFor();
        assert.equal(await name.inputValue(), "taken");
        assert.equal(await readFile(file, "utf8"), original);
        if (screenshots)
          await page.screenshot({
            path: `${screenshots}-${locale}-conflict.png`,
          });

        const newName = label("共有", "shared");
        await name.fill("");
        if (locale === "ja") {
          const ime = await page.context().newCDPSession(page);
          await name.focus();
          await ime.send("Input.imeSetComposition", {
            text: "きょうゆう",
            selectionStart: 5,
            selectionEnd: 5,
          });
          for (const key of ["Enter", "Escape"])
            assert.equal(
              await name.evaluate(
                (input, key) =>
                  input.dispatchEvent(
                    new KeyboardEvent("keydown", {
                      key,
                      isComposing: true,
                      bubbles: true,
                      cancelable: true,
                    }),
                  ),
                key,
              ),
              false,
              `IME の変換中は ${key} を改名操作に使わない`,
            );
          await ime.send("Input.insertText", { text: newName });
          assert.equal(await name.inputValue(), newName);
          await ime.detach();
        } else {
          await name.fill(newName);
        }
        await showPreview.click();
        const apply = dialog.getByRole("button", {
          name: label("適用", "Apply"),
          exact: true,
        });
        const modified = dialog.locator(".editor.modified .view-lines");
        await modified
          .filter({ hasText: new RegExp(`target:\\s*&${newName}\\s+blue`) })
          .waitFor();
        await modified
          .filter({ hasText: new RegExp(`picked:\\s*\\*${newName}`) })
          .waitFor();
        await modified.filter({ hasText: /preserved:\s*\*taken/ }).waitFor();
        await modified.filter({ hasText: /other:\s*\*base/ }).waitFor();
        assert.equal(await readFile(file, "utf8"), original);
        await dialog.locator('[aria-busy="false"]').waitFor();
        if (screenshots)
          await page.screenshot({ path: `${screenshots}-${locale}-diff.png` });

        await apply.click();
        await dialog.waitFor({ state: "hidden" });
        await page.waitForFunction(
          () => !!document.activeElement?.closest(".gc-file-host"),
        );
        const renamedReference = lines.filter({
          hasText: new RegExp(`picked:\\s*\\*${newName}`),
        });
        await renamedReference.waitFor();
        assert.equal(await readFile(file, "utf8"), original);

        const saved = page
          .locator(".gc-file-editor")
          .getByText(label("保存済み", "Saved"), { exact: true });
        await page.keyboard.press("Control+z");
        await lines.filter({ hasText: /picked:\s*\*base/ }).waitFor();
        await page.keyboard.press("Control+s");
        await saved.waitFor();
        assert.equal(
          await readFile(file, "utf8"),
          yamlWithAnchor("base", pending),
        );

        await page.keyboard.press("Control+y");
        await renamedReference.waitFor();
        await page.keyboard.press("Control+s");
        await saved.waitFor();
        assert.equal(
          await readFile(file, "utf8"),
          yamlWithAnchor(newName, pending),
        );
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
