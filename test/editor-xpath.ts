import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Locator, Page } from "playwright";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { Service } from "../src/service.ts";

const scratch = mkdtempSync(join(tmpdir(), "grove-editor-xpath-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repository = join(scratch, "repo");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();
const modifier = process.platform === "darwin" ? "Meta" : "Control";
const screenshots = process.env.GROVE_XPATH_SCREENSHOTS;
const actionTimeoutMs = 5_000;

try {
  mkdirSync(repository);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  const saved = "<catalog>\n  <item>保存済み</item>\n</catalog>\n";
  writeFileSync(join(repository, "catalog.xml"), saved);
  writeFileSync(
    join(repository, "other.xml"),
    "<other><item>Separate file</item></other>",
  );
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repository, "XML の確認");
  const errors: string[] = [];
  const externalRequests: string[] = [];
  const traces: string[] = [];

  async function openCatalog(
    locale: "ja" | "en",
    width: number,
    expireOnXPathReply = false,
  ) {
    const page = await browser.newPage({ viewport: { width, height: 780 } });
    page.setDefaultTimeout(actionTimeoutMs);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.text().includes("xpath-private-trace"))
        traces.push(message.text());
    });
    await page.context().route("http://127.0.0.1:19401/**", async (route) => {
      externalRequests.push(route.request().url());
      await route.abort();
    });
    await page.exposeFunction(
      "invoke",
      (method: string, ...args: unknown[]) => {
        assert(Object.hasOwn(service.api, method), method);
        const operation: unknown = Reflect.get(service.api, method);
        assert(typeof operation === "function", method);
        return Reflect.apply(operation, service.api, args);
      },
    );
    await page.addInitScript(
      ({ id, locale }) => {
        localStorage.setItem("grove.locale", locale);
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify("catalog.xml"));
        window.grove = { invoke: window.invoke, on: () => () => {} };
      },
      { id: session.id, locale },
    );
    if (expireOnXPathReply) {
      await page.addInitScript(() => {
        window.Worker = class extends Worker {
          constructor(url: string | URL, options?: WorkerOptions) {
            super(url, options);
            if (!String(url).includes("/xpath.worker-")) return;
            this.addEventListener(
              "message",
              () => {
                document.documentElement.dataset.xpathReply = "received";
                const now = performance.now.bind(performance);
                Object.defineProperty(performance, "now", {
                  value: () => now() + 2_100,
                });
              },
              { once: true },
            );
          }
        };
      });
    }
    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    return page;
  }

  async function replaceXml(page: Page, text: string) {
    await page
      .locator('.gc-file-host[aria-busy="false"] .view-line')
      .first()
      .click();
    await page.keyboard.press(`${modifier}+a`);
    await page.keyboard.press("Backspace");
    await page.keyboard.insertText(text);
  }

  async function assertVisibleInPanel(
    value: Locator,
    message = "補足を展開したパネルで最初の結果の値を読める",
  ) {
    await value.waitFor();
    assert.equal(
      await value.evaluate(
        (element, timeoutMs) =>
          new Promise<boolean>((resolve) => {
            const observer = new IntersectionObserver(
              ([entry]) => {
                if (entry?.intersectionRatio !== 1) return;
                window.clearTimeout(deadline);
                observer.disconnect();
                resolve(true);
              },
              { threshold: 1 },
            );
            const deadline = window.setTimeout(() => {
              observer.disconnect();
              resolve(false);
            }, timeoutMs);
            observer.observe(element);
          }),
        actionTimeoutMs,
      ),
      true,
      message,
    );
  }

  const page = await openCatalog("ja", 1280);
  await replaceXml(page, "<catalog><item>編集中</item></catalog>");
  await page
    .locator(".gc-file-host")
    .getByText("編集中", { exact: true })
    .waitFor();

  await page.getByRole("button", { name: "XPath", exact: true }).click();
  const xpath = page.getByRole("region", { name: "XPath", exact: true });
  const expression = xpath.getByRole("textbox", { name: "XPath 3.1 の式" });
  assert.equal(
    await expression.evaluate((input) => document.activeElement === input),
    true,
  );
  await expression.fill("//item");
  await expression.press("Enter");
  await xpath.getByText("1 件", { exact: true }).waitFor();
  await xpath.getByText("/Q{}catalog[1]/Q{}item[1]", { exact: true }).waitFor();
  await xpath.getByText("編集中", { exact: true }).waitFor();
  assert.equal(readFileSync(join(session.cwd, "catalog.xml"), "utf8"), saved);

  await replaceXml(
    page,
    [
      '<catalog xmlns="urn:catalog">',
      '  <item id="1">一冊目</item>',
      '  <item id="2">二冊目</item>',
      "</catalog>",
    ].join("\n"),
  );
  await xpath
    .getByRole("alert")
    .getByText("XML が更新されました。もう一度実行してください。")
    .waitFor();
  assert.equal(await xpath.getByText("編集中", { exact: true }).count(), 0);
  assert.equal(await expression.inputValue(), "//item");
  await expression.press("Enter");
  await xpath.getByText("0 件", { exact: true }).waitFor();
  await xpath.getByText("名前空間", { exact: true }).click();
  await xpath
    .getByRole("textbox", { name: "接頭辞=URI（1行に1件）" })
    .fill("c=urn:catalog");
  await expression.fill("//c:item[@id='2']");
  await expression.press("Enter");
  await xpath
    .getByText("/Q{urn:catalog}catalog[1]/Q{urn:catalog}item[2]", {
      exact: true,
    })
    .waitFor();
  await assertVisibleInPanel(xpath.getByText("二冊目", { exact: true }));
  if (screenshots) await page.screenshot({ path: `${screenshots}-ja.png` });

  await page.setViewportSize({ width: 1280, height: 660 });
  await expression.fill("//c:item[@id='1']");
  await expression.press("Enter");
  for (const text of [
    "名前空間",
    "1 件",
    "/Q{urn:catalog}catalog[1]/Q{urn:catalog}item[1]",
    "一冊目",
  ]) {
    await assertVisibleInPanel(
      xpath.getByText(text, { exact: true }),
      `補足を開いて再実行した後に「${text}」が見える`,
    );
  }
  await assertVisibleInPanel(
    expression,
    "最初の結果と一緒に式の入力欄が見える",
  );
  assert.equal(
    await expression.evaluate((input) => document.activeElement === input),
    true,
  );
  if (screenshots)
    await page.screenshot({ path: `${screenshots}-ja-short.png` });

  await expression.fill("//*[");
  await expression.press("Enter");
  await assertVisibleInPanel(
    xpath
      .getByRole("alert")
      .getByText("XPath 式を評価できません。式と名前空間を確認してください。", {
        exact: true,
      }),
    "評価の失敗理由が補足を開いた状態でも見える",
  );
  await page.setViewportSize({ width: 1280, height: 780 });

  const bindings = xpath.getByRole("textbox", {
    name: "接頭辞=URI（1行に1件）",
  });
  await bindings.fill("fn=urn:catalog");
  await expression.fill("//fn:item");
  await expression.press("Enter");
  await xpath
    .getByRole("alert")
    .getByText(
      "評価器の接頭辞と重複しています。別の接頭辞を指定し、式も変更してください。",
    )
    .waitFor();
  await bindings.fill("c=urn:catalog");

  await expression.fill("count(//c:item)");
  await expression.press("Enter");
  await xpath.getByText("数値", { exact: true }).waitFor();
  await xpath.getByText("2", { exact: true }).waitFor();
  await expression.fill("node-name(/*)");
  await expression.press("Enter");
  await xpath.getByText("テキスト", { exact: true }).waitFor();
  await xpath.getByText("Q{urn:catalog}catalog", { exact: true }).waitFor();
  await expression.fill("namespace-uri(/*)");
  await expression.press("Enter");
  await xpath.getByText("urn:catalog", { exact: true }).waitFor();
  await xpath.getByText("テキスト", { exact: true }).waitFor();

  await expression.fill("''");
  await expression.press("Enter");
  await xpath.getByText("空の値", { exact: true }).waitFor();
  await expression.fill(`'""'`);
  await expression.press("Enter");
  await xpath.getByText('""', { exact: true }).waitFor();
  assert.equal(await xpath.getByText("空の値", { exact: true }).count(), 0);

  const localFixture = join(scratch, "external.xml");
  writeFileSync(localFixture, "<outside>読み取り禁止</outside>");
  await expression.fill("//*[");
  await expression.press("Enter");
  await xpath
    .getByRole("alert")
    .getByText("XPath 式を評価できません。式と名前空間を確認してください。")
    .waitFor();
  for (const query of [
    `doc('${pathToFileURL(localFixture).href}')`,
    "unparsed-text('http://127.0.0.1:19401/outside.txt')",
    "Q{urn:outside}load('http://127.0.0.1:19401/outside.xml')",
    "resolve-uri('relative.xml', 'http://127.0.0.1:19401/catalog.xml')",
  ]) {
    await expression.fill(query);
    await expression.press("Enter");
    await xpath
      .getByRole("alert")
      .getByText(
        "関数を使用できません。関数名、引数の数、名前空間を確認してください。",
      )
      .waitFor();
  }
  await expression.fill("trace('visible-result', 'xpath-private-trace')");
  await expression.press("Enter");
  await xpath.getByText("visible-result", { exact: true }).waitFor();
  assert.deepEqual(externalRequests, []);
  assert.deepEqual(traces, []);

  await replaceXml(
    page,
    '<!DOCTYPE catalog SYSTEM "http://127.0.0.1:19401/catalog.dtd"><catalog/>',
  );
  await expression.fill("//*");
  await expression.press("Enter");
  await xpath
    .getByRole("alert")
    .getByText("DOCTYPE を含む XML は評価できません。")
    .waitFor();
  assert.deepEqual(externalRequests, []);
  await replaceXml(page, "<catalog>");
  await expression.press("Enter");
  await xpath
    .getByRole("alert")
    .getByText("XML の構文を修正して再実行してください。")
    .waitFor();
  await replaceXml(page, "<catalog/>");

  await expression.fill("1 to 1000000000");
  await expression.press("Enter");
  const resultLimit = xpath.getByText(
    "先頭 100 件を表示しています。式を絞り込めます。",
  );
  await assertVisibleInPanel(resultLimit, "結果の件数と表示上限が見える");
  assert.equal(await xpath.getByRole("listitem").count(), 100);
  await resultLimit.click();
  await page.keyboard.press("End");
  await assertVisibleInPanel(
    xpath.getByText("100", { exact: true }),
    "結果をスクロールすると末尾の値が見える",
  );
  await assertVisibleInPanel(
    expression,
    "結果をスクロールしても入力欄が見える",
  );

  await expression.fill(
    "count(for $i in 1 to 1000000000 return if ($i mod 2 = 0) then $i else ())",
  );
  await expression.press("Enter");
  await xpath.getByText("XPath を評価しています…", { exact: true }).waitFor();
  await replaceXml(page, "<catalog><item>更新後</item></catalog>");
  await xpath
    .getByRole("alert")
    .getByText("XML が更新されました。もう一度実行してください。")
    .waitFor();
  await expression.press("Enter");
  await xpath
    .getByRole("alert")
    .getByText(
      "評価に時間がかかりすぎました。式を絞り込んで再実行してください。",
    )
    .waitFor();
  await expression.fill("//item");
  await expression.press("Enter");
  await xpath.getByText("更新後", { exact: true }).waitFor();
  await expression.dispatchEvent("keydown", {
    key: "Escape",
    isComposing: true,
  });
  assert(await xpath.isVisible());
  await expression.evaluate((input) => {
    const compositionKey = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
    });
    Object.defineProperty(compositionKey, "keyCode", { value: 229 });
    input.dispatchEvent(compositionKey);
  });
  assert(await xpath.isVisible());
  await xpath.getByText("更新後", { exact: true }).click();
  const results = xpath.getByRole("region", { name: "XPath の結果" });
  assert.equal(
    await results.evaluate((region) => document.activeElement === region),
    true,
  );
  await page.keyboard.press("Escape");
  await xpath.waitFor({ state: "hidden" });
  await page
    .locator(".gc-file-host :focus")
    .first()
    .waitFor({ state: "attached" });
  await page.close();

  const english = await openCatalog("en", 820);
  await english.getByRole("button", { name: "XPath", exact: true }).click();
  const englishXPath = english.getByRole("region", {
    name: "XPath",
    exact: true,
  });
  const englishExpression = englishXPath.getByRole("textbox", {
    name: "XPath 3.1 expression",
  });
  await englishExpression.fill("//item");
  await englishExpression.press("Enter");
  await englishXPath
    .getByText("/Q{}catalog[1]/Q{}item[1]", { exact: true })
    .waitFor();
  await englishXPath.getByText("1 result", { exact: true }).waitFor();
  const scope = englishXPath.getByText("Evaluation scope and limits", {
    exact: true,
  });
  await scope.click();
  await englishXPath
    .getByText("Results display as nodes, text, numbers, or booleans.", {
      exact: false,
    })
    .waitFor();
  await assertVisibleInPanel(
    englishXPath.getByText("保存済み", { exact: true }),
  );
  if (screenshots) await english.screenshot({ path: `${screenshots}-en.png` });

  await scope.click();
  await english.setViewportSize({ width: 820, height: 660 });
  await scope.click();
  await assertVisibleInPanel(scope, "補足を開いても見出しが見える");
  for (const text of ["1 result", "/Q{}catalog[1]/Q{}item[1]", "保存済み"]) {
    await assertVisibleInPanel(
      englishXPath.getByText(text, { exact: true }),
      `補足を開いたまま「${text}」が見える`,
    );
  }
  if (screenshots)
    await english.screenshot({ path: `${screenshots}-en-short.png` });
  await english.keyboard.press("End");
  await assertVisibleInPanel(
    englishXPath.getByText('//*[@xml:id="foo"]', { exact: true }),
    "補足をスクロールすると末尾の例まで読める",
  );
  await assertVisibleInPanel(
    englishXPath.getByText("保存済み", { exact: true }),
    "補足をスクロールしても結果が見える",
  );
  await english.keyboard.press("Home");
  await assertVisibleInPanel(scope, "補足の先頭に戻ると見出しを操作できる");
  await scope.click();
  await englishXPath.getByText('//*[@xml:id="foo"]', { exact: true }).waitFor({
    state: "hidden",
  });
  await english.setViewportSize({ width: 820, height: 780 });

  await english.keyboard.press("Shift");
  await english.keyboard.press("Shift");
  await english.getByTestId("search").fill("other.xml");
  await english
    .locator(".palette .selected")
    .filter({ hasText: "other.xml" })
    .waitFor();
  await english.keyboard.press("Enter");
  await englishXPath.waitFor({ state: "hidden" });
  await english
    .locator(".gc-file-host")
    .getByText("Separate file", { exact: true })
    .waitFor();
  await english.getByRole("button", { name: "XPath", exact: true }).click();
  assert.equal(await englishExpression.inputValue(), "");
  await english.keyboard.insertText("//*[");
  await english.keyboard.press("Tab");
  const evaluateButton = englishXPath.getByRole("button", { name: "Evaluate" });
  assert.equal(
    await evaluateButton.evaluate(
      (button) => document.activeElement === button,
    ),
    true,
    "Tab で実行ボタンに移動する",
  );
  await english.keyboard.press("Enter");
  await englishXPath
    .getByRole("alert")
    .getByText(
      "Could not evaluate the XPath expression. Check its syntax and namespaces.",
      { exact: true },
    )
    .waitFor();
  assert.equal(
    await evaluateButton.evaluate(
      (button) => document.activeElement === button,
    ),
    true,
    "評価後も実行ボタンにフォーカスが残る",
  );
  await english.keyboard.press("Escape");
  await englishXPath.waitFor({ state: "hidden" });
  await english
    .locator(".gc-file-host :focus")
    .first()
    .waitFor({ state: "attached" });
  await english.getByRole("button", { name: "XPath", exact: true }).click();
  await english.keyboard.insertText("//item");
  await english.keyboard.press("Enter");
  await englishXPath.getByText("Separate file", { exact: true }).waitFor();
  await english.close();

  const expiredReply = await openCatalog("en", 820, true);
  await expiredReply
    .getByRole("button", { name: "XPath", exact: true })
    .click();
  const expiredXPath = expiredReply.getByRole("region", {
    name: "XPath",
    exact: true,
  });
  const expiredExpression = expiredXPath.getByRole("textbox", {
    name: "XPath 3.1 expression",
  });
  await expiredExpression.fill("//item");
  await expiredExpression.press("Enter");
  await expiredXPath
    .getByRole("alert")
    .getByText("Evaluation timed out.", { exact: false })
    .waitFor();
  assert.equal(
    await expiredXPath.getByText("1 result", { exact: true }).count(),
    0,
  );
  assert.equal(
    await expiredReply.locator("html").getAttribute("data-xpath-reply"),
    "received",
  );
  await expiredReply.close();

  assert.equal(readFileSync(join(session.cwd, "catalog.xml"), "utf8"), saved);
  assert.deepEqual(errors, []);
} catch (error) {
  const page = browser.contexts().at(-1)?.pages().at(-1);
  if (screenshots && page) {
    await page
      .screenshot({ path: `${screenshots}-failure.png` })
      .catch(() => {});
  }
  throw error;
} finally {
  await browser.close();
  service.store.db.close();
  rmSync(scratch, { recursive: true, force: true });
}
