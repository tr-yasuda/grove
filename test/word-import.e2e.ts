import JSZip from "jszip";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";

const profile = mkdtempSync(join(tmpdir(), "grove-word-import-"));
const service = new Service(join(profile, "sessions.sqlite"), () => {});
const browser = await launchChromium();
const screenshots = process.env.GROVE_IMPORT_SCREENSHOTS;

try {
  const source = join(profile, "作業手順.docx");
  const docx = await new JSZip()
    .file(
      "[Content_Types].xml",
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    )
    .file(
      "_rels/.rels",
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    )
    .file(
      "word/_rels/document.xml.rels",
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.invalid/guide" TargetMode="External"/></Relationships>',
    )
    .file(
      "word/document.xml",
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>引き継ぎ</w:t></w:r></w:p>
      <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>手順</w:t></w:r></w:p>
      <w:p><w:hyperlink r:id="rId2"><w:r><w:t>参考資料</w:t></w:r></w:hyperlink></w:p>
    </w:body></w:document>`,
    )
    .generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  writeFileSync(source, docx);
  const errors: string[] = [];
  for (const locale of ["ja", "en"] as const) {
    const labels = (ja: string, en: string) => (locale === "ja" ? ja : en);
    const page = await browser.newPage({
      viewport:
        locale === "ja"
          ? { width: 1280, height: 800 }
          : { width: 390, height: 760 },
    });
    page.setDefaultTimeout(5000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.exposeFunction(
      "invoke",
      async (method: string, ...args: unknown[]) => {
        const operation: unknown =
          Object.hasOwn(service.api, method) &&
          Reflect.get(service.api, method);
        assert(typeof operation === "function", method);
        return Reflect.apply(operation, service.api, args);
      },
    );
    await page.addInitScript((language) => {
      localStorage.setItem("grove.locale", language);
      window.grove = { invoke: window.invoke, on: () => () => {} };
    }, locale);
    await page.goto(new URL("../dist/index.html", import.meta.url).href);

    const startup = page.getByRole("dialog", {
      name: labels("新規セッション", "New session"),
      exact: true,
    });
    await startup.waitFor();
    await page.keyboard.press("Escape");
    await startup.waitFor({ state: "hidden" });

    const commandPalette = labels("コマンドパレット", "Command palette");
    const commandButton = page.getByRole("button", {
      name: commandPalette,
      exact: true,
    });
    await commandButton.click();
    const commands = page.getByRole("combobox", { name: commandPalette });
    const title = labels("Word を Markdown に変換", "Import Word as Markdown");
    await commands.fill(title);
    await page.getByRole("option", { name: new RegExp(title) }).waitFor();
    await commands.press("Enter");

    const dialog = page.getByRole("dialog", { name: title, exact: true });
    const file = dialog.getByLabel(labels("Word ファイル", "Word file"));
    await file.waitFor();
    assert(await file.evaluate((input) => input === document.activeElement));
    await file.setInputFiles({
      name: "破損.docx",
      mimeType: "application/octet-stream",
      buffer: Buffer.from("broken"),
    });
    await dialog.getByRole("alert").waitFor();
    assert.equal(await dialog.getByRole("textbox").count(), 0);
    if (screenshots)
      await page.screenshot({
        path: screenshots + "-" + locale + "-error.png",
      });
    const requests: string[] = [];
    page.on("request", (request) => {
      if (/^https?:/.test(request.url())) requests.push(request.url());
    });
    await file.setInputFiles(source);
    const output = await dialog.getByRole("textbox").inputValue();
    assert.match(output, /^# 引き継ぎ/m);
    assert.match(output, /\*\*手順\*\*/);
    assert.match(output, /参考資料/);
    assert(!output.includes("example.invalid"));
    if (screenshots)
      await page.screenshot({ path: screenshots + "-" + locale + ".png" });
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      dialog
        .getByRole("button", {
          name: labels("Markdown をダウンロード", "Download Markdown"),
        })
        .click(),
    ]);
    assert.equal(download.suggestedFilename(), "作業手順.md");
    await download.saveAs(join(profile, locale + ".md"));
    assert.equal(readFileSync(join(profile, locale + ".md"), "utf8"), output);
    assert.deepEqual(readFileSync(source), docx);
    assert.deepEqual(requests, []);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert(
      await commandButton.evaluate(
        (button) => button === document.activeElement,
      ),
    );
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  rmSync(profile, { recursive: true, force: true });
}
