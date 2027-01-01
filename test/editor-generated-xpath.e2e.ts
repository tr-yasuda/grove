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

const file = "catalog.xml";
const saved = '<catalog xmlns="urn:catalog"><item>保存済み</item></catalog>\n';
const draft = [
  '<catalog xmlns="urn:catalog" xmlns:a="urn:catalog" xmlns:b="urn:catalog">',
  "  <a:item>一冊目</a:item>",
  "  <b:item>二冊目</b:item>",
  "</catalog>",
].join("\n");
const modifier = process.platform === "darwin" ? "Meta" : "Control";
const screenshots = process.env.GROVE_GENERATE_XPATH_SCREENSHOTS;

void test("未保存の XML から XPath を生成し、既存の式を保持したまま対象だけを評価する", async (context) => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-generate-xpath-"));
  context.after(() => rm(scratch, { recursive: true, force: true }));
  process.env.ADE_WORKTREES = join(scratch, "trees");

  const repository = join(scratch, "repo");
  await mkdir(repository);
  await writeFile(join(repository, file), saved);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", file);
  git(...testGitIdentity, "commit", "-qm", "Initial");

  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  const requests = editorRequests(service.api);
  try {
    const browser = await launchChromium();
    try {
      for (const locale of ["ja", "en"] as const) {
        await context.test(
          locale === "ja"
            ? "日本語のファイル操作とエディターの右クリックから生成する"
            : "英語のファイル操作とエディターの右クリックから生成する",
          async () => {
            const label = (ja: string, en: string) =>
              locale === "ja" ? ja : en;
            const session = await service.api.create(
              repository,
              `XML ${locale}`,
            );
            const page = await browser.newPage({
              viewport: { width: locale === "ja" ? 1_280 : 390, height: 780 },
            });
            page.setDefaultTimeout(6_000);
            const pageErrors: string[] = [];
            page.on("pageerror", (error) => pageErrors.push(error.message));
            try {
              await page
                .context()
                .grantPermissions(["clipboard-read", "clipboard-write"]);
              await page.exposeFunction("invoke", requests.invoke);
              await page.addInitScript(
                ({ sessionId, file, locale }) => {
                  localStorage.setItem("grove.locale", locale);
                  localStorage.setItem("current", JSON.stringify(sessionId));
                  localStorage.setItem("editing", "true");
                  localStorage.setItem("selected", JSON.stringify(file));
                  window.grove = { invoke: window.invoke, on: () => () => {} };
                },
                { sessionId: session.id, file, locale },
              );
              await page.goto(
                new URL("../dist/index.html", import.meta.url).href,
              );
              const pane = page.locator('.gc-file-host[aria-busy="false"]');
              const lines = pane.locator(".view-line");
              await lines.first().click();
              await page.keyboard.press(`${modifier}+a`);
              await page.evaluate(
                (text) => navigator.clipboard.writeText(text),
                draft,
              );
              await page.keyboard.press(`${modifier}+v`);
              await lines.filter({ hasText: "二冊目" }).waitFor();

              await page
                .getByRole("button", { name: "XPath", exact: true })
                .click();
              const xpath = page.getByRole("region", {
                name: "XPath",
                exact: true,
              });
              const expression = xpath.getByRole("textbox", {
                name: label("XPath 3.1 の式", "XPath 3.1 expression"),
              });
              await xpath
                .getByText(label("名前空間", "Namespaces"), { exact: true })
                .click();
              const namespaces = xpath.getByRole("textbox", {
                name: label(
                  "接頭辞=URI（1行に1件）",
                  "prefix=URI (one per line)",
                ),
              });
              const priorExpression = "count(/book:catalog/*)";
              const priorNamespaces = "book=urn:catalog";
              await namespaces.fill(priorNamespaces);
              const results = xpath.getByRole("region", {
                name: label("XPath の結果", "XPath results"),
              });
              async function evaluatePriorExpression() {
                await expression.fill(priorExpression);
                await expression.press("Enter");
                await results.getByText("2", { exact: true }).waitFor();
              }

              const title = label("XPath を生成", "Generate XPath");
              const dialog = page.getByRole("dialog", {
                name: title,
                exact: true,
              });
              const generated = dialog.getByRole("textbox", {
                name: label("生成した XPath", "Generated XPath"),
              });
              const copy = dialog.getByRole("button", {
                name: label("式をコピー", "Copy expression"),
                exact: true,
              });

              async function copyAndEvaluate(expected: string, source: string) {
                await generated.waitFor();
                assert(
                  await generated.evaluate(
                    (field) =>
                      field instanceof HTMLTextAreaElement && field.readOnly,
                  ),
                );
                assert(
                  await dialog.evaluate((panel) =>
                    panel.contains(document.activeElement),
                  ),
                  "結果が表示されてもモーダル内のフォーカスを保つ",
                );
                const path = await generated.inputValue();
                assert(path.startsWith("/"));
                if (screenshots)
                  await page.screenshot({
                    path: `${screenshots}-${locale}-${source}.png`,
                  });
                await page.evaluate(() => navigator.clipboard.writeText(""));
                await copy.click();
                await page.waitForFunction(
                  async (path) =>
                    (await navigator.clipboard.readText()) === path,
                  path,
                );
                await page.keyboard.press("Escape");
                await dialog.waitFor({ state: "hidden" });
                await page.waitForFunction(
                  () => !!document.activeElement?.closest(".gc-file-host"),
                );
                assert.equal(await expression.inputValue(), priorExpression);
                assert.equal(await namespaces.inputValue(), priorNamespaces);
                await results.getByText("2", { exact: true }).waitFor();

                await expression.fill("");
                await expression.press(`${modifier}+v`);
                assert.equal(await expression.inputValue(), path);
                await expression.press("Enter");
                await results
                  .getByText(label("1 件", "1 result"), { exact: true })
                  .waitFor();
                const match = results.getByRole("listitem");
                assert.equal(await match.count(), 1);
                await match.getByText(expected, { exact: true }).waitFor();
              }

              await evaluatePriorExpression();
              const first = lines.filter({ hasText: "一冊目" });
              await first.click({ position: { x: 40, y: 8 } });
              await page
                .getByRole("button", {
                  name: label("このファイルの操作", "Actions for this file"),
                  exact: true,
                })
                .click();
              await page
                .getByRole("searchbox", {
                  name: label("ファイルの操作を検索", "Search file actions"),
                })
                .fill("XPath");
              await page
                .getByRole("button", { name: title, exact: true })
                .press("Enter");
              await copyAndEvaluate("一冊目", "actions");

              await evaluatePriorExpression();
              await lines.filter({ hasText: "二冊目" }).click({
                button: "right",
                position: { x: 40, y: 8 },
              });
              // Monaco 0.58 はメニューを開いた直後の誤選択を防ぐため、100ms 後に mouseup の監視を始める。
              const menuAction = page.getByRole("menuitem", {
                name: title,
                exact: true,
              });
              await menuAction.click({ delay: 120 });
              await copyAndEvaluate("二冊目", "context-menu");

              await first.click({ position: { x: 40, y: 8 } });
              await page.keyboard.press("Shift+ArrowRight");
              await page.keyboard.press("Shift+F10");
              await menuAction.click({ delay: 120 });
              await dialog
                .getByText(
                  label(
                    "対象のタグや属性などにカーソルを1つ置いてください。",
                    "Place a single caret on a node such as a tag or attribute.",
                  ),
                  { exact: true },
                )
                .waitFor();
              assert.equal(await generated.count(), 0);
              assert.equal(await copy.count(), 0);
              await page.keyboard.press("Escape");
              await dialog.waitFor({ state: "hidden" });
              await first.click();
              await page.keyboard.press(`${modifier}+a`);
              await page.evaluate(
                (text) => navigator.clipboard.writeText(text),
                '<?xml version="1.1"?>\n' + draft,
              );
              await page.keyboard.press(`${modifier}+v`);
              await lines.filter({ hasText: "1.1" }).waitFor();
              await first.click({ position: { x: 40, y: 8 } });
              await page.keyboard.press("Shift+F10");
              await menuAction.click({ delay: 120 });
              await dialog
                .getByText(
                  label(
                    "XPath の生成には XML 1.0 の文書を使ってください。",
                    "XPath generation requires an XML 1.0 document.",
                  ),
                )
                .waitFor();
              assert.equal(await generated.count(), 0);
              assert.equal(await copy.count(), 0);
              if (screenshots)
                await page.screenshot({
                  path: screenshots + "-" + locale + "-version.png",
                });
              await page.keyboard.press("Escape");
              await dialog.waitFor({ state: "hidden" });
              assert.equal(
                await readFile(join(session.cwd, file), "utf8"),
                saved,
              );
              assert.deepEqual(pageErrors, []);
            } catch (error) {
              if (screenshots)
                await page.screenshot({
                  path: screenshots + "-" + locale + "-failure.png",
                });
              throw error;
            } finally {
              await page.close();
            }
          },
        );
      }
    } finally {
      await browser.close();
    }
  } finally {
    await requests.drain();
    await service.shutdown();
    service.store.db.close();
  }
});
