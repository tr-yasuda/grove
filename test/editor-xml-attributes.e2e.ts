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

const path = "catalog.xml";
const original =
  "\uFEFF<catalog>\r\n  <item state='open'/>\r\n  <item state=\"open\"/>\r\n  <item state='closed'><price>old</price></item>\r\n</catalog>\r\n";
const pending = "<!-- draft 🐿 -->\r\n";
const changed =
  "\uFEFF" +
  pending +
  "<catalog>\r\n  <item state='ready &amp; waiting'/>\r\n  <item state=\"ready &amp; waiting\"/>\r\n  <item state='closed'><price>old</price></item>\r\n</catalog>\r\n";

test("未保存の XML で兄弟の属性編集と子要素の追加をプレビューし、各操作を一度で元に戻す", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-xml-attributes-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  const requests = editorRequests(service.api);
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
        const label = (ja: string, en: string) => (locale === "ja" ? ja : en);
        const session = await service.api.create(repository, `XML ${locale}`);
        const page = await browser.newPage({
          viewport: { width: locale === "ja" ? 860 : 760, height: 670 },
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
        await page.keyboard.press("Control+Home");
        await page.keyboard.insertText(pending);
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowRight");

        async function start(
          name = label("XML 属性を編集", "Edit XML attributes"),
          search = label("Edit XML attributes", "XML 属性を編集"),
        ) {
          const actions = page.getByRole("button", {
            name: label("このファイルの操作", "Actions for this file"),
            exact: true,
          });
          if ((await actions.getAttribute("aria-expanded")) !== "true")
            await actions.click();
          await page
            .getByRole("searchbox", {
              name: label("ファイルの操作を検索", "Search file actions"),
            })
            .fill(search);
          await page
            .getByRole("button", {
              name,
              exact: true,
            })
            .press("Enter");
        }
        const form = page.getByRole("dialog", {
          name: label("XML 属性を編集", "Edit XML attributes"),
        });
        const preview = page.getByRole("dialog", {
          name: label("XML 属性の変更を確認", "Preview XML attribute edits"),
        });
        const screenshots = process.env.GROVE_XML_ATTRIBUTES_SCREENSHOTS;
        const value = form.getByRole("textbox", {
          name: label("新しい値", "New value"),
        });
        async function previewChange(siblings: boolean) {
          await start();
          await value.fill("ready & waiting");
          const scope = form.getByRole("checkbox", {
            name: label(
              "同じ親の同名要素にも適用",
              "Include same-name siblings",
            ),
          });
          assert.equal(await scope.isChecked(), false);
          if (siblings) await scope.check();
          if (screenshots)
            await page.screenshot({
              path: `${screenshots}-${locale}-form.png`,
            });
          await form
            .getByRole("button", {
              name: label("プレビュー", "Preview"),
              exact: true,
            })
            .click();
          await preview
            .getByRole("button", { name: label("適用", "Apply"), exact: true })
            .waitFor();
          await preview.locator('[aria-busy="false"]').waitFor();
        }
        await previewChange(false);
        await preview
          .getByText(label("変更する要素 1 件", "1 element to edit"), {
            exact: true,
          })
          .waitFor();
        await preview
          .getByRole("button", { name: label("キャンセル", "Cancel") })
          .click();
        await page.waitForFunction(
          () => !!document.activeElement?.closest(".gc-file-host"),
        );
        await previewChange(true);
        await preview
          .getByText(label("変更する要素 2 件", "2 elements to edit"), {
            exact: true,
          })
          .waitFor();
        const modified = preview.locator(
          ".monaco-diff-editor .editor.modified .view-line",
        );
        await modified.filter({ hasText: "ready" }).first().waitFor();
        assert.equal(await modified.filter({ hasText: "ready" }).count(), 2);
        assert.equal(await readFile(join(session.cwd, path), "utf8"), original);
        if (screenshots)
          await page.screenshot({
            path: `${screenshots}-${locale}-preview.png`,
          });
        await preview
          .getByRole("button", { name: label("適用", "Apply"), exact: true })
          .click();
        await preview.waitFor({ state: "hidden" });
        await pane
          .locator(".view-line")
          .filter({ hasText: "ready" })
          .first()
          .waitFor();
        assert.equal(await readFile(join(session.cwd, path), "utf8"), original);
        await page.waitForFunction(
          () => !!document.activeElement?.closest(".gc-file-host"),
        );
        await page.keyboard.press("Control+z");
        await pane
          .locator(".view-line")
          .filter({ hasText: "ready" })
          .first()
          .waitFor({ state: "hidden" });
        await page.keyboard.press("Control+s");
        await page
          .getByText(label("保存済み", "Saved"), { exact: true })
          .waitFor();
        assert.equal(
          await readFile(join(session.cwd, path), "utf8"),
          "\uFEFF" + pending + original.slice(1),
        );
        await page.keyboard.press("Control+y");
        await pane
          .locator(".view-line")
          .filter({ hasText: "ready" })
          .first()
          .waitFor();
        await page.keyboard.press("Control+s");
        await page
          .getByText(label("保存済み", "Saved"), { exact: true })
          .waitFor();
        assert.equal(await readFile(join(session.cwd, path), "utf8"), changed);

        await page.keyboard.press("Control+Home");
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowRight");
        await start();
        const operation = form.getByRole("combobox", {
          name: label("操作", "Operation"),
        });
        await operation.selectOption("add");
        await form
          .getByRole("textbox", { name: label("属性名", "Attribute name") })
          .fill("priority");
        await value.fill("high");
        await form
          .getByRole("button", {
            name: label("プレビュー", "Preview"),
            exact: true,
          })
          .click();
        await preview
          .getByRole("button", { name: label("適用", "Apply"), exact: true })
          .click();
        const priority = pane
          .locator(".view-line")
          .filter({ hasText: 'priority="high"' });
        await priority.waitFor();
        await page.waitForFunction(
          () => !!document.activeElement?.closest(".gc-file-host"),
        );
        await start();
        await operation.selectOption("remove");
        await form
          .getByRole("combobox", { name: label("属性名", "Attribute name") })
          .selectOption("priority");
        await form
          .getByRole("button", {
            name: label("プレビュー", "Preview"),
            exact: true,
          })
          .click();
        await preview
          .getByRole("button", { name: label("適用", "Apply"), exact: true })
          .click();
        await priority.waitFor({ state: "hidden" });
        await page.waitForFunction(
          () => !!document.activeElement?.closest(".gc-file-host"),
        );
        await page.keyboard.press("Control+z");
        await priority.waitFor();
        await page.keyboard.press("Control+z");
        await priority.waitFor({ state: "hidden" });
        assert.equal(await readFile(join(session.cwd, path), "utf8"), changed);
        await page.keyboard.press("Control+Home");
        await page.keyboard.insertText("<!-- keep -->\r\n");
        for (let i = 0; i < 2; i++) await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Home");
        await page.keyboard.press("ArrowRight");
        if (locale === "en")
          await page.setViewportSize({ width: 390, height: 620 });
        const childTitle = label("XML の子要素を追加", "Add XML child element");
        await start(childTitle, label("subtag", "子要素"));
        const child = page.getByRole("dialog", { name: childTitle });
        await child
          .getByRole("textbox", {
            name: label("子要素名", "Child element name"),
          })
          .fill("price");
        await child
          .getByRole("textbox", {
            name: label("子要素のテキスト", "Child element text"),
          })
          .fill("A & B");
        await child
          .getByRole("checkbox", {
            name: label(
              "同じ親の同名要素にも適用",
              "Include same-name siblings",
            ),
          })
          .check();
        if (screenshots)
          await page.screenshot({
            path: screenshots + "-" + locale + "-child.png",
          });
        await child
          .getByRole("button", { name: label("プレビュー", "Preview") })
          .click();
        const additions = page.getByRole("dialog", {
          name: label("子要素の追加を確認", "Preview child elements"),
        });
        await additions
          .getByText(
            label(
              "同名の子要素があるため除外した要素 1 件",
              "Skipped because the child already exists: 1",
            ),
          )
          .waitFor();
        await additions.locator('[aria-busy="false"]').waitFor();
        if (screenshots)
          await page.screenshot({
            path: screenshots + "-" + locale + "-additions.png",
          });
        await additions
          .getByRole("button", { name: label("適用", "Apply"), exact: true })
          .click();
        const inserted = pane
          .locator(".view-line")
          .filter({ hasText: "A &amp; B" });
        await inserted.first().waitFor();
        assert.equal(await inserted.count(), 2);
        await page.waitForFunction(
          () => !!document.activeElement?.closest(".gc-file-host"),
        );
        await page.keyboard.press("Control+z");
        await inserted.first().waitFor({ state: "hidden" });
        await pane.locator(".view-line").filter({ hasText: "keep" }).waitFor();
        assert.equal(await readFile(join(session.cwd, path), "utf8"), changed);
        await page.keyboard.press("Control+y");
        await inserted.first().waitFor();
        await page.keyboard.press("Control+s");
        await page
          .getByText(label("保存済み", "Saved"), { exact: true })
          .waitFor();
        assert.equal(
          await readFile(join(session.cwd, path), "utf8"),
          "\uFEFF<!-- keep -->\r\n" +
            changed
              .slice(1)
              .replaceAll("/>", "><price>A &amp; B</price></item>"),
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
