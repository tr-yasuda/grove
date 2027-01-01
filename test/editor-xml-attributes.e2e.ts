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

test("XML の要素全体と兄弟要素の内容を囲み、差分と保存結果を確認する", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-xml-wrap-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  const requests = editorRequests(service.api);
  const original =
    "\uFEFF<catalog>\r\n  <item title='a > b'>A &amp; <price/> B</item>\r\n  <item><![CDATA[<raw>]]></item>\r\n</catalog>\r\n";
  const firstItem = "<item title='a > b'>A &amp; <price/> B</item>";
  const secondItem = "<item><![CDATA[<raw>]]></item>";
  const entire = "<group><item title='a > b'>A &amp; <price/> B</item></group>";
  const firstContents =
    "<item title='a > b'><group>A &amp; <price/> B</group></item>";
  const secondContents = "<item><group><![CDATA[<raw>]]></group></item>";
  const screenshots = process.env.GROVE_XML_ATTRIBUTES_SCREENSHOTS;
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
        const session = await service.api.create(
          repository,
          `Wrap XML ${locale}`,
        );
        const worktreeFile = join(session.cwd, path);
        const page = await browser.newPage({
          viewport: { width: locale === "ja" ? 860 : 390, height: 670 },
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
        async function selectFirstItem() {
          await page.keyboard.press("Control+Home");
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("ArrowDown");
          for (let index = 0; index < 3; index++)
            await page.keyboard.press("ArrowRight");
        }

        const title = label("XML 要素を囲む", "Wrap XML element");
        const form = page.getByRole("dialog", { name: title });
        const preview = page.getByRole("dialog", {
          name: label("XML の囲みを確認", "Preview XML wrapping"),
        });
        const actions = page.getByRole("button", {
          name: label("このファイルの操作", "Actions for this file"),
          exact: true,
        });
        const editorLines = '.gc-file-host[aria-busy="false"] .view-lines';
        const modifiedLines =
          "dialog[open] .monaco-diff-editor .editor.modified .view-lines";
        async function waitForRenderedXml(
          selector: string,
          wrappers: number,
          ...fragments: string[]
        ) {
          await page.waitForFunction(
            ({ selector, wrappers, fragments }) => {
              const rendered = document.querySelector(selector)?.textContent;
              if (rendered === undefined || rendered === null) return false;
              const compactXml = rendered.replace(/\s/gu, "");
              return (
                (compactXml.match(/<group>/gu)?.length ?? 0) === wrappers &&
                fragments.every((fragment) =>
                  compactXml.includes(fragment.replace(/\s/gu, "")),
                )
              );
            },
            { selector, wrappers, fragments },
          );
        }
        async function openPreview(contents: boolean) {
          await selectFirstItem();
          if ((await actions.getAttribute("aria-expanded")) !== "true")
            await actions.click();
          await page
            .getByRole("searchbox", {
              name: label("ファイルの操作を検索", "Search file actions"),
            })
            .fill(label("Wrap XML element", "XML 要素を囲む"));
          await page
            .getByRole("button", { name: title, exact: true })
            .press("Enter");
          await form
            .getByRole("textbox", { name: label("囲む要素名", "Wrapper name") })
            .fill("group");
          assert.equal(
            await form
              .getByRole("radio", { name: label("要素全体", "Entire element") })
              .isChecked(),
            true,
          );
          const siblings = form.getByRole("checkbox", {
            name: label(
              "同名の兄弟もそれぞれ囲む",
              "Wrap each same-name sibling",
            ),
          });
          assert.equal(await siblings.isChecked(), false);
          if (contents) {
            await form
              .getByRole("radio", {
                name: label("要素の内容", "Element contents"),
              })
              .check();
            await siblings.check();
            if (screenshots)
              await page.screenshot({
                path: `${screenshots}-${locale}-wrap-form.png`,
              });
          }
          await form
            .getByRole("button", {
              name: label("プレビュー", "Preview"),
              exact: true,
            })
            .click();
          await preview.locator('[aria-busy="false"]').waitFor();
        }

        async function applyPreview() {
          await preview
            .getByRole("button", { name: label("適用", "Apply"), exact: true })
            .click();
          await preview.waitFor({ state: "hidden" });
          await page.waitForFunction(
            () => !!document.activeElement?.closest(".gc-file-host"),
          );
          assert.equal(await readFile(worktreeFile, "utf8"), original);
        }

        await openPreview(false);
        await waitForRenderedXml(modifiedLines, 1, entire);
        assert.equal(await readFile(worktreeFile, "utf8"), original);
        if (screenshots)
          await page.screenshot({
            path: `${screenshots}-${locale}-wrap-entire.png`,
          });
        await applyPreview();
        await waitForRenderedXml(editorLines, 1, entire, pending);
        await page.keyboard.press("Control+z");
        await waitForRenderedXml(
          editorLines,
          0,
          firstItem,
          secondItem,
          pending,
        );

        await openPreview(true);
        await waitForRenderedXml(
          modifiedLines,
          2,
          firstContents,
          secondContents,
        );
        assert.equal(await readFile(worktreeFile, "utf8"), original);
        if (screenshots)
          await page.screenshot({
            path: `${screenshots}-${locale}-wrap-contents.png`,
          });
        await applyPreview();
        await waitForRenderedXml(
          editorLines,
          2,
          firstContents,
          secondContents,
          pending,
        );
        await page.keyboard.press("Control+z");
        await waitForRenderedXml(
          editorLines,
          0,
          firstItem,
          secondItem,
          pending,
        );
        await page.keyboard.press("Control+y");
        await waitForRenderedXml(
          editorLines,
          2,
          firstContents,
          secondContents,
          pending,
        );
        await page.keyboard.press("Control+s");
        await page
          .getByText(label("保存済み", "Saved"), { exact: true })
          .waitFor();
        assert.equal(
          await readFile(worktreeFile, "utf8"),
          "\uFEFF" +
            pending +
            original
              .slice(1)
              .replace(firstItem, firstContents)
              .replace(secondItem, secondContents),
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

test("XML のタグだけを外し、ファイル全体の差分を確認してから保存する", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-xml-unwrap-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  const requests = editorRequests(service.api);
  const root = "<group>";
  const firstGroup =
    "<group role='outer'>A &amp; <group><![CDATA[<raw>]]></group><!-- keep -->B</group>";
  const emptyGroup = "<group/>";
  const otherParent = "<section><group><price/></group></section>";
  const protectedGroup = "<unsafe xmlns='urn:inner'><item/></unsafe>";
  const initial = [
    "\uFEFF" + root,
    "  " + firstGroup,
    "  " + emptyGroup,
    "  " + otherParent,
    "  " + protectedGroup,
    "</group>",
    "",
  ].join("\r\n");
  const allUnwrapped = [
    "\uFEFF" + pending + root,
    "  A &amp; <![CDATA[<raw>]]><!-- keep -->B",
    "  ",
    "  <section><price/></section>",
    "  " + protectedGroup,
    "</group>",
    "",
  ].join("\r\n");
  const screenshots = process.env.GROVE_XML_ATTRIBUTES_SCREENSHOTS;
  try {
    await mkdir(repository);
    await writeFile(join(repository, path), initial);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const browser = await launchChromium();
    try {
      for (const locale of ["ja", "en"]) {
        const label = (ja: string, en: string) => (locale === "ja" ? ja : en);
        const session = await service.api.create(
          repository,
          `Unwrap XML ${locale}`,
        );
        const worktreeFile = join(session.cwd, path);
        const page = await browser.newPage({
          viewport: { width: locale === "ja" ? 860 : 390, height: 670 },
        });
        page.setDefaultTimeout(6_000);
        await page
          .context()
          .grantPermissions(["clipboard-read", "clipboard-write"]);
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
        const editorSelector = '.gc-file-host[aria-busy="false"]';
        const pane = page.locator(editorSelector);
        await pane.locator(".view-line").first().click();
        await page.keyboard.press("Control+Home");
        await page.keyboard.insertText(pending);

        const title = label("XML タグを外す", "Unwrap XML tag");
        const dialog = page.getByRole("dialog", { name: title, exact: true });
        const preview = page.getByRole("dialog", {
          name: label("タグを外した結果を確認", "Preview unwrapped XML"),
          exact: true,
        });
        const apply = preview.getByRole("button", {
          name: label("適用", "Apply"),
          exact: true,
        });
        const editorLines = editorSelector + " .view-lines";
        const modifiedLines =
          "dialog[open] .monaco-diff-editor .editor.modified .view-lines";

        async function start(line: number, column: number) {
          await page.keyboard.press("Control+Home");
          for (let row = 1; row < line; row++)
            await page.keyboard.press("ArrowDown");
          for (let offset = 1; offset < column; offset++)
            await page.keyboard.press("ArrowRight");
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
            .fill(label("Unwrap XML tag", "XML タグを外す"));
          await page
            .getByRole("button", { name: title, exact: true })
            .press("Enter");
        }

        const draft = pending + initial.slice(1);
        const singleUnwrapped = draft.replace(
          firstGroup,
          "A &amp; <group><![CDATA[<raw>]]></group><!-- keep -->B",
        );
        async function checkXml(selector: string, expected: string) {
          // 折り返しで画面外に移った行は Monaco が DOM に残さないため、全選択して本文を照合する。
          await page
            .locator(selector + " .view-line")
            .first()
            .click();
          await page.evaluate(() => navigator.clipboard.writeText(""));
          await page.keyboard.press("Control+a");
          await page.keyboard.press("Control+c");
          const actual = await page.evaluate(() =>
            navigator.clipboard.readText(),
          );
          assert.equal(
            actual.replaceAll("\r\n", "\n"),
            expected.replaceAll("\r\n", "\n"),
          );
          await page.keyboard.press("ArrowLeft");
        }

        async function openPreview() {
          await dialog
            .getByRole("button", {
              name: label("プレビュー", "Preview"),
              exact: true,
            })
            .click();
          await preview.locator('[aria-busy="false"]').waitFor();
        }

        async function waitForEditorFocus() {
          await page.waitForFunction(
            () => !!document.activeElement?.closest(".gc-file-host"),
          );
        }

        await start(3, 4);
        const single = dialog.getByRole("radio", {
          name: label("この要素 (1)", "This element (1)"),
          exact: true,
        });
        const siblings = dialog.getByRole("radio", {
          name: label("同名の兄弟 (2)", "Same-name siblings (2)"),
          exact: true,
        });
        const file = dialog.getByRole("radio", {
          name: label(
            "ファイル内の同名要素 (4)",
            "Same-name elements in this file (4)",
          ),
          exact: true,
        });
        await single.waitFor();
        assert.equal(await single.isChecked(), true);
        await siblings.waitFor();
        await file.waitFor();
        if (screenshots)
          await page.screenshot({
            path: `${screenshots}-${locale}-unwrap-form.png`,
          });

        await openPreview();
        await checkXml(modifiedLines, singleUnwrapped);
        await preview
          .getByRole("button", {
            name: label("キャンセル", "Cancel"),
            exact: true,
          })
          .click();
        await waitForEditorFocus();
        await checkXml(editorLines, draft);
        assert.equal(await readFile(worktreeFile, "utf8"), initial);

        await start(2, 2);
        await dialog
          .getByRole("alert")
          .filter({
            hasText: label(
              "ルート要素は外せません。",
              "The root element must stay.",
            ),
          })
          .waitFor();
        assert.equal(await apply.count(), 0);
        await dialog
          .getByRole("button", {
            name: label("エディターに戻る", "Back to editor"),
            exact: true,
          })
          .click();
        await waitForEditorFocus();

        await start(6, 4);
        await dialog
          .getByRole("button", {
            name: label("プレビュー", "Preview"),
            exact: true,
          })
          .click();
        await dialog
          .getByRole("alert")
          .filter({
            hasText: new RegExp(label("名前空間", "namespace"), "iu"),
          })
          .waitFor();
        assert.equal(await apply.count(), 0);
        await page.keyboard.press("Escape");
        await waitForEditorFocus();
        assert.equal(await readFile(worktreeFile, "utf8"), initial);

        await start(3, 4);
        await file.check();
        const rootNotice = label(
          "同名のルート要素は残します。",
          "The root element with this name will be kept.",
        );
        await dialog.getByText(rootNotice, { exact: true }).waitFor();
        await openPreview();
        await preview.getByText(rootNotice, { exact: true }).waitFor();
        await preview
          .getByText(
            label(
              "削除する属性・名前空間宣言 1 件・空の要素 1 件",
              "Attributes and namespace declarations to remove: 1 · Empty elements to remove: 1",
            ),
            { exact: true },
          )
          .waitFor();
        assert.equal(await readFile(worktreeFile, "utf8"), initial);
        if (screenshots)
          await page.screenshot({
            path: `${screenshots}-${locale}-unwrap-preview.png`,
          });
        await checkXml(modifiedLines, allUnwrapped.slice(1));
        await apply.click();
        await preview.waitFor({ state: "hidden" });
        await waitForEditorFocus();
        await checkXml(editorLines, allUnwrapped.slice(1));
        assert.equal(await readFile(worktreeFile, "utf8"), initial);

        await page.keyboard.press("Control+z");
        await checkXml(editorLines, draft);
        await page.keyboard.press("Control+y");
        await checkXml(editorLines, allUnwrapped.slice(1));
        await page.keyboard.press("Control+s");
        await page
          .getByText(label("保存済み", "Saved"), { exact: true })
          .waitFor();
        assert.equal(await readFile(worktreeFile, "utf8"), allUnwrapped);
        assert.equal(await readFile(join(repository, path), "utf8"), initial);
        assert.equal(git("status", "--porcelain").toString(), "");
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
