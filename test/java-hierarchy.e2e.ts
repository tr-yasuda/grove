import type { Page } from "playwright";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const javaRoot = "orders/src/main/java/example";
const paymentPath = `${javaRoot}/Payment.java`;
const cardPath = `${javaRoot}/Card.java`;
const card =
  "package example;\n\n// Stored payment method.\npublic class Card implements Payment {\n public void pay(String code) {}\n public void pay(Integer amount) {}\n}\n";
const payment =
  "package example;\n\npublic interface Payment extends Charge<Integer> {\n  void pay(Integer amount);\n}\n";

type Scenario = (
  page: Page,
  japanese: boolean,
  cwd: string,
  screenshots?: string,
) => Promise<void>;

function hierarchyTest(title: string, inspect: Scenario) {
  test(
    title,
    {
      timeout: 60_000,
      skip: jdkCompilerAvailable() ? false : "JDK 17 以降が必要です。",
    },
    async () => {
      const scratch = await mkdtemp(
        join(tmpdir(), "grove-java-hierarchy-browser-"),
      );
      const repository = join(scratch, "repo");
      process.env.ADE_WORKTREES = join(scratch, "trees");
      const service = new Service(join(scratch, "sessions.sqlite"), () => {});
      try {
        for (const [path, content] of [
          [paymentPath, payment],
          [cardPath, card],
          [
            `${javaRoot}/Charge.java`,
            "package example; interface Charge<T> { void pay(T amount); }\n",
          ],
          [
            `${javaRoot}/GiftCard.java`,
            "package example; class GiftCard extends Card {}\n",
          ],
        ]) {
          await mkdir(dirname(join(repository, path)), { recursive: true });
          await writeFile(join(repository, path), content);
        }
        const git = (...args: string[]) =>
          execFileSync("git", args, { cwd: repository });
        git("init", "-q");
        git("add", ".");
        git(...testGitIdentity, "commit", "-qm", "Initial");
        const screenshots = process.env.GROVE_JAVA_HIERARCHY_SCREENSHOTS;
        const browser = await launchChromium();
        try {
          const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
            ...service.api,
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
          for (const locale of ["ja", "en"] as const) {
            const japanese = locale === "ja";
            const session = await service.create(
              repository,
              `Java hierarchy ${locale}`,
            );
            const page = await browser.newPage({
              viewport: { width: japanese ? 1320 : 780, height: 800 },
            });
            page.setDefaultTimeout(12_000);
            page.on("pageerror", (error) => errors.push(error.message));
            await page.exposeFunction(
              "invoke",
              (operation: string, ...args: unknown[]) =>
                dispatchDesktopRequest(handlers, operation, args),
            );
            await page.addInitScript(
              ({ id, path, locale }) => {
                localStorage.setItem("current", JSON.stringify(id));
                localStorage.setItem("selected", JSON.stringify(path));
                localStorage.setItem("editing", "true");
                localStorage.setItem("grove.locale", locale);
                Reflect.set(window, "grove", {
                  invoke: (operation: string, ...args: unknown[]) =>
                    Reflect.get(window, "invoke")(operation, ...args),
                  on: () => () => {},
                });
              },
              { id: session.id, path: paymentPath, locale },
            );
            await page.goto(
              new URL("../dist/index.html", import.meta.url).href,
            );
            await inspect(page, japanese, session.cwd, screenshots);
            await page.close();
          }
          assert.deepEqual(errors, []);
        } finally {
          await browser.close();
        }
      } finally {
        await service.shutdown();
        await rm(scratch, { recursive: true, force: true });
      }
    },
  );
}
hierarchyTest(
  "Java の型階層を辿り、保存版を再照合して宣言行を開く",
  async (page, japanese, cwd, screenshots) => {
    const locale = japanese ? "ja" : "en";
    const editor = page.locator('.gc-file-host[aria-busy="false"]');
    const currentFile = () =>
      page.evaluate(() =>
        JSON.parse(localStorage.getItem("selected") ?? "null"),
      );
    const title = japanese ? "Java の型階層" : "Java type hierarchy";
    const opener = page.getByRole("button", { name: title, exact: true });
    const panel = page.getByRole("region", { name: title });
    await editor
      .locator(".view-line")
      .filter({ hasText: "interface Payment" })
      .click();
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    await page
      .getByRole("button", {
        name: japanese ? "このファイルの操作" : "Actions for this file",
        exact: true,
      })
      .click();
    await page
      .getByRole("searchbox", {
        name: japanese ? "ファイルの操作を検索" : "Search file actions",
      })
      .fill("java type hierarchy");
    await opener.press("Enter");
    const open = panel.getByRole("button", {
      name: japanese
        ? "example.Card の宣言を開く"
        : "Open declaration of example.Card",
      exact: true,
    });
    const parents = panel.getByRole("list", {
      name: japanese ? "直接の親型" : "Direct supertypes",
    });
    const children = panel.getByRole("list", {
      name: japanese ? "直接の子型" : "Direct subtypes",
    });
    await parents.getByText("extends ↑", { exact: true }).waitFor();
    await parents
      .getByRole("button", {
        name: japanese
          ? "example.Charge を中心に表示"
          : "Center on example.Charge",
      })
      .waitFor();
    await children.getByText("implements ↑", { exact: true }).waitFor();
    assert.equal(
      await children.getByRole("button", { name: /GiftCard/ }).count(),
      0,
    );
    assert.equal(await currentFile(), paymentPath);
    if (screenshots)
      await page.screenshot({ path: `${screenshots}-${locale}.png` });

    await children
      .getByRole("button", {
        name: japanese ? "example.Card を中心に表示" : "Center on example.Card",
      })
      .press("Enter");
    const centered = panel.getByRole("heading", {
      name: "class example.Card",
    });
    await centered.waitFor();
    assert(
      await centered.evaluate((heading) => document.activeElement === heading),
    );
    await parents.getByText("implements ↑", { exact: true }).waitFor();
    await children
      .getByRole("button", {
        name: japanese
          ? "example.GiftCard を中心に表示"
          : "Center on example.GiftCard",
      })
      .waitFor();
    await children.getByText("extends ↑", { exact: true }).waitFor();
    assert.equal(
      await parents.getByRole("button", { name: /Charge/ }).count(),
      0,
    );
    assert.equal(await currentFile(), paymentPath);
    if (screenshots)
      await page.screenshot({
        path: `${screenshots}-${locale}-centered.png`,
      });

    const addedPath = join(cwd, javaRoot, "Cash.java");
    const generated = Array.from(
      { length: japanese ? 101 : 0 },
      (_, index) =>
        `class Variant${String(index).padStart(3, "0")} extends Card {}\n`,
    ).join("");
    await writeFile(
      addedPath,
      "package example; class Cash implements Payment { public void pay(Integer amount) {} }\n" +
        generated,
    );
    try {
      await open.press("Enter");
      await panel
        .getByRole("alert")
        .filter({
          hasText: japanese
            ? /解析後に Java ファイルが変わりました/u
            : /Java files changed after analysis/u,
        })
        .waitFor();
      assert.equal(await currentFile(), paymentPath);
      if (screenshots && japanese)
        await page.screenshot({ path: `${screenshots}-ja-stale.png` });
      await panel
        .getByRole("button", {
          name: japanese ? "更新" : "Refresh",
          exact: true,
        })
        .click();
      await children
        .getByRole("button", {
          name: japanese
            ? "example.Cash を中心に表示"
            : "Center on example.Cash",
        })
        .waitFor();

      if (japanese) {
        await children
          .getByRole("button", { name: "example.Card を中心に表示" })
          .click();
        await panel
          .getByText("直接の子型 1–20 / 102", { exact: true })
          .waitFor();
        assert.equal(await children.getByRole("listitem").count(), 20);
        await panel.getByRole("button", { name: "次の子型" }).click();
        await children
          .getByRole("button", {
            name: "example.Variant020 を中心に表示",
          })
          .waitFor();
        assert.equal(await children.getByRole("listitem").count(), 20);
        assert.equal(
          await children
            .getByRole("button", {
              name: "example.Variant000 を中心に表示",
            })
            .count(),
          0,
        );
        if (screenshots)
          await page.screenshot({ path: `${screenshots}-ja-paged.png` });
      }

      await panel.press("Escape");
      await panel.waitFor({ state: "hidden" });
      assert(
        await opener.evaluate((button) => document.activeElement === button),
      );
      await opener.press("Enter");
      await open.press("Enter");
      const cardLine = editor
        .locator(".view-line")
        .filter({ hasText: "public class Card implements Payment" });
      await cardLine.waitFor();
      await editor
        .locator(".active-line-number")
        .getByText("4", { exact: true })
        .waitFor();
      assert.equal(await currentFile(), cardPath);
      await editor.locator(".monaco-editor.focused").waitFor();
      if (screenshots)
        await page.screenshot({
          path: `${screenshots}-${locale}-target.png`,
        });

      await cardLine.click();
      await page.keyboard.press("End");
      await page.keyboard.insertText(" // draft");
      await editor.getByText("// draft", { exact: true }).waitFor();
      const actions = page.getByRole("button", {
        name: japanese ? "このファイルの操作" : "Actions for this file",
        exact: true,
      });
      await actions.click();
      await page
        .getByRole("searchbox", {
          name: japanese ? "ファイルの操作を検索" : "Search file actions",
        })
        .fill("java type hierarchy");
      await opener.press("Enter");
      await panel
        .getByText(
          japanese
            ? "ファイルを保存してから型階層を開いてください。"
            : "Save the file before opening the type hierarchy.",
          { exact: true },
        )
        .waitFor();
      assert.equal(await currentFile(), cardPath);
      assert.equal(await readFile(join(cwd, cardPath), "utf8"), card);
    } finally {
      await rm(addedPath, { force: true });
    }
  },
);

hierarchyTest(
  "メソッドの上位宣言と継承先を照合し、実装元の正しいオーバーロードを開く",
  async (page, japanese, cwd, screenshots) => {
    if (!japanese) await page.setViewportSize({ width: 390, height: 790 });
    const editor = page.locator('.gc-file-host[aria-busy="false"]');
    await editor
      .locator(".view-line")
      .filter({ hasText: "void pay(Integer" })
      .click();
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    const title = japanese ? "Java のメソッド階層" : "Java method hierarchy";
    async function showMethods() {
      await page
        .getByRole("button", {
          name: japanese ? "このファイルの操作" : "Actions for this file",
          exact: true,
        })
        .click();
      await page
        .getByRole("searchbox", {
          name: japanese ? "ファイルの操作を検索" : "Search file actions",
        })
        .fill("java method hierarchy");
      await page
        .getByRole("button", { name: title, exact: true })
        .press("Enter");
    }
    await showMethods();
    const panel = page.getByRole("region", { name: title });
    await panel
      .getByRole("button", { name: /example\.Charge\.pay\(T\)/ })
      .waitFor();
    const inherited = panel.getByRole("listitem", { name: "example.GiftCard" });
    await inherited
      .getByText(japanese ? "メソッドを継承" : "Inherited method", {
        exact: true,
      })
      .waitFor();
    const open = inherited.getByRole("button", {
      name: /example\.Card\.pay\((?:java\.lang\.)?Integer\)/,
    });
    assert.equal(
      await panel.getByRole("button", { name: /pay\(.*String/ }).count(),
      0,
    );
    const locale = japanese ? "ja" : "en";
    if (screenshots)
      await page.screenshot({
        path: screenshots + "-" + locale + "-methods.png",
      });
    await open.focus();
    assert(
      await panel.evaluate(
        (element) => element.scrollWidth <= element.clientWidth + 1,
      ),
    );
    if (screenshots)
      await page.screenshot({
        path: screenshots + "-" + locale + "-inherit.png",
      });
    if (japanese) {
      await writeFile(
        join(cwd, javaRoot, "Cash.java"),
        "package example; class Cash extends Card {}\n",
      );
      await open.press("Enter");
      await panel
        .getByRole("alert")
        .filter({
          hasText:
            "解析後に Java ファイルが変わりました。階層を更新してください。",
        })
        .waitFor();
      await panel.getByRole("button", { name: "更新" }).click();
      await panel.getByRole("listitem", { name: "example.Cash" }).waitFor();
    }
    if (japanese) {
      await panel
        .getByRole("button", { name: /example\.Charge\.pay\(T\)/ })
        .press("Enter");
      await editor
        .locator(".view-line")
        .filter({ hasText: "interface Charge<T>" })
        .waitFor();
      await editor.locator(".monaco-editor.focused").waitFor();
      assert.equal(
        await page.evaluate(() =>
          JSON.parse(localStorage.getItem("selected") ?? "null"),
        ),
        javaRoot + "/Charge.java",
      );
      await showMethods();
    }
    await open.press("Enter");
    await editor
      .locator(".view-line")
      .filter({ hasText: "public void pay(Integer" })
      .waitFor();
    await editor
      .locator(".active-line-number")
      .getByText("6", { exact: true })
      .waitFor();
    await editor.locator(".monaco-editor.focused").waitFor();
    if (screenshots)
      await page.screenshot({ path: screenshots + "-" + locale + "-open.png" });
  },
);
