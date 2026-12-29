import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Locator, Page } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const files = {
  "Example.groovy": "def report() {\n    def items = [1, 2]\n    \n}\n",
  "build.gradle":
    "tasks.register('report') {\n\tdef numbers = [-1, 2]\n\titems.each_item\n\teach_item_suffix\n\tfil\n}\n",
  "build.gradle.kts": "each_item\n",
  "Typing.groovy": "def report() {\n    \n    \n}\n",
};
type ExampleFile = keyof typeof files;

async function withEditor(
  locale: "ja" | "en",
  path: ExampleFile,
  check: (page: Page, worktree: string) => Promise<void>,
) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-groovy-snippets-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const inFlight = new Set<Promise<unknown>>();
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  try {
    await mkdir(repository);
    for (const [path, text] of Object.entries(files))
      await writeFile(join(repository, path), text);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.api.create(
      repository,
      "Groovy 定型コードの試験",
    );
    const browser = await launchChromium();
    try {
      const context = await browser.newContext({
        viewport: { width: locale === "ja" ? 1440 : 1020, height: 740 },
      });
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      await context.exposeFunction(
        "invoke",
        (method: string, ...args: unknown[]) => {
          if (method === "setDialogLanguage") return;
          assert(Object.hasOwn(service.api, method), method);
          const handler: unknown = Reflect.get(service.api, method);
          assert(typeof handler === "function", method);
          const pending = Promise.resolve(
            Reflect.apply(handler, service.api, args),
          );
          inFlight.add(pending);
          return pending.finally(() => inFlight.delete(pending));
        },
      );
      await context.addInitScript(
        ({ id, locale, path }) => {
          localStorage.setItem("grove.locale", locale);
          localStorage.setItem("current", JSON.stringify(id));
          localStorage.setItem("editing", "true");
          localStorage.setItem("selected", JSON.stringify(path));
          window.grove = { invoke: window.invoke, on: () => () => {} };
        },
        { id: session.id, locale, path },
      );
      await page.goto(new URL("../dist/index.html", import.meta.url).href);
      await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
      await check(page, session.cwd);
      assert.deepEqual(pageErrors, []);
    } finally {
      await browser.close();
    }
  } finally {
    // 保存済みの表示後も inspect が Git オブジェクトを書き込むことがある。
    await Promise.allSettled(inFlight);
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
}

function codeLines(page: Page) {
  return page.locator('.gc-file-host[aria-busy="false"] .view-line');
}

function holdNextSnippetRead() {
  const open = indexedDB.open;
  indexedDB.open = function (name, version) {
    const request = open.call(this, name, version);
    if (name !== "grove-code-snippets") return request;
    indexedDB.open = open;
    Object.defineProperty(request, "onsuccess", {
      set(callback: (this: IDBOpenDBRequest, event: Event) => void) {
        request.addEventListener(
          "success",
          (event) => {
            window.addEventListener(
              "release-groovy-snippet-read",
              () => callback.call(request, event),
              { once: true },
            );
            document.documentElement.dataset.groovySnippetRead = "held";
          },
          { once: true },
        );
      },
    });
    return request;
  };
}

async function expectNoOption(option: Locator) {
  await assert.rejects(option.waitFor({ timeout: 500 }), {
    name: "TimeoutError",
  });
}

test("空行から Groovy の反復を見つけ、入力欄を移動し、Undo で空行に戻す", async () => {
  const path = "Example.groovy";
  await withEditor("ja", path, async (page, worktree) => {
    await page.getByRole("button", { name: "定型コード", exact: true }).click();
    const manager = page.getByRole("region", {
      name: "定型コード",
      exact: true,
    });
    await manager
      .getByRole("button", { name: "新規登録", exact: true })
      .waitFor();
    await manager.getByRole("button", { name: "閉じる", exact: true }).click();

    const lines = codeLines(page);
    await lines.nth(2).click({ button: "right" });
    // Monaco 0.58 ignores menu mouse-up events for 100 ms after opening.
    await page
      .getByRole("menuitem", { name: /定型コードの候補を表示/ })
      .click({ delay: 120 });
    const each = page.getByRole("option", {
      name: /each_item.*要素を順に処理/,
    });
    await each.waitFor();
    await page
      .getByRole("option", { name: /filter_items.*条件に合う要素を取り出す/ })
      .waitFor();
    await page
      .getByRole("option", { name: /if_not_null.*null でなければ処理/ })
      .waitFor();
    await page
      .getByRole("option", { name: /if_null.*null の場合に処理/ })
      .waitFor();
    await page.keyboard.press("Control+Space");
    await page
      .locator(".suggest-details")
      .getByText(/items\.each \{ item ->/)
      .waitFor();
    const screenshots = process.env.GROVE_GROOVY_SNIPPET_SCREENSHOTS;
    if (screenshots) await page.screenshot({ path: screenshots + "-ja.png" });
    await page.keyboard.press("Enter");
    await lines
      .nth(2)
      .filter({ hasText: /items\.each\s+\{\s+item\s+->/ })
      .waitFor();
    await page.keyboard.press("Control+z");
    await lines.nth(2).filter({ hasText: /^\s*$/ }).waitFor();

    await page.keyboard.press("Control+Alt+Space");
    await each.waitFor();
    const inputMethod = await page.context().newCDPSession(page);
    const composing = page.locator(
      '.gc-file-host[data-editor-composing="true"]',
    );
    try {
      await inputMethod.send("Input.imeSetComposition", {
        text: "か",
        selectionStart: 1,
        selectionEnd: 1,
      });
      await composing.waitFor();
      await expectNoOption(each);
      await page.keyboard.press("Control+Alt+Space");
      await expectNoOption(each);
      await inputMethod.send("Input.imeSetComposition", {
        text: "",
        selectionStart: 0,
        selectionEnd: 0,
      });
      await composing.waitFor({ state: "hidden" });
    } finally {
      await inputMethod.detach();
    }
    await page.keyboard.press("Control+Alt+Space");
    await each.waitFor();
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("names");
    await page.keyboard.press("Tab");
    await page.keyboard.insertText("name");
    await page.keyboard.press("Tab");
    await page.keyboard.insertText("println name");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await page.getByText("保存済み", { exact: true }).waitFor();
    assert.equal(
      await readFile(join(worktree, path), "utf8"),
      "def report() {\n    def items = [1, 2]\n    names.each { name ->\n        println name\n    }\n}\n",
    );
  });
});

test("Gradle の候補で絞り込みを挿入し、レシーバ、単語途中、Kotlin に Groovy の候補を出さない", async () => {
  const path = "build.gradle";
  await withEditor("en", path, async (page, worktree) => {
    const lines = codeLines(page);
    await page.getByRole("button", { name: "Snippets", exact: true }).click();
    const manager = page.getByRole("region", { name: "Snippets", exact: true });
    await manager.getByRole("button", { name: "New snippet" }).waitFor();
    await manager.getByRole("button", { name: "Close", exact: true }).click();

    const each = page.getByRole("option", {
      name: /each_item.*Iterate over items/,
    });
    await lines.nth(2).click();
    await page.keyboard.press("End");
    await page.keyboard.press("Control+Alt+Space");
    await expectNoOption(each);
    await lines
      .nth(2)
      .filter({ hasText: /items\.each_item$/ })
      .waitFor();

    await lines.nth(3).click();
    await page.keyboard.press("End");
    for (let i = 0; i < "_suffix".length; i++)
      await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Control+Alt+Space");
    await expectNoOption(each);
    await lines
      .nth(3)
      .filter({ hasText: /each_item_suffix$/ })
      .waitFor();

    await lines.nth(4).click();
    await page.keyboard.press("End");
    await page.keyboard.press("Control+Alt+Space");
    await page
      .getByRole("option", { name: /filter_items.*Filter items/ })
      .waitFor();
    await page.keyboard.press("Control+Space");
    await page
      .locator(".suggest-details")
      .getByText(/items\.findAll/)
      .waitFor();
    const screenshots = process.env.GROVE_GROOVY_SNIPPET_SCREENSHOTS;
    if (screenshots) await page.screenshot({ path: screenshots + "-en.png" });

    await page.keyboard.press("Enter");
    await page.keyboard.insertText("positive");
    await page.keyboard.press("Tab");
    await page.keyboard.insertText("numbers");
    await page.keyboard.press("Tab");
    await page.keyboard.insertText("it > 0");
    await page.keyboard.press("Tab");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByText("Saved", { exact: true }).waitFor();
    assert.equal(
      await readFile(join(worktree, path), "utf8"),
      files[path].replace(
        "\tfil\n",
        "\tdef positive = numbers.findAll {\n\t\tit > 0\n\t}\n",
      ),
    );

    await page.getByTitle("build.gradle.kts", { exact: true }).click();
    await lines
      .nth(0)
      .filter({ hasText: /^each_item$/ })
      .click();
    await page.keyboard.press("End");
    await page.keyboard.press("Control+Alt+Space");
    await expectNoOption(each);
    assert.equal(
      await readFile(join(worktree, "build.gradle.kts"), "utf8"),
      "each_item\n",
    );
  });
});

test("読み込みが終わるまで同名の組み込み候補を保留し、個人の登録を選べる", async () => {
  const path = "Example.groovy";
  await withEditor("ja", path, async (page, worktree) => {
    const snippetsButton = page.getByRole("button", {
      name: "定型コード",
      exact: true,
    });
    const manager = page.getByRole("region", {
      name: "定型コード",
      exact: true,
    });
    await snippetsButton.click();
    await manager.getByRole("button", { name: "新規登録" }).click();
    await manager.getByRole("textbox", { name: "短い名前" }).fill("each_item");
    await manager
      .getByRole("textbox", { name: "定型コードの本文" })
      .fill("println 'personal'");
    await manager.getByRole("button", { name: "登録する" }).click();
    await manager.getByRole("button", { name: "編集 · each_item" }).waitFor();
    await manager.getByRole("button", { name: "閉じる", exact: true }).click();

    await page.addInitScript(holdNextSnippetRead);
    await page.reload();
    await page.waitForFunction(
      () => document.documentElement.dataset.groovySnippetRead === "held",
    );
    const line = codeLines(page).nth(2);
    await line.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText("each_item");
    await page.keyboard.press("Control+Alt+Space");
    await expectNoOption(page.getByRole("option", { name: /each_item/ }));
    await line.filter({ hasText: /each_item$/ }).waitFor();

    await snippetsButton.click();
    await manager.getByText("読み込み中…").waitFor();
    await page.evaluate(() =>
      window.dispatchEvent(new Event("release-groovy-snippet-read")),
    );
    await manager.getByRole("button", { name: "編集 · each_item" }).waitFor();
    await manager.getByRole("button", { name: "閉じる", exact: true }).click();
    await line.click();
    await page.keyboard.press("End");
    await page.keyboard.press("Control+Alt+Space");
    await page
      .getByRole("option", { name: /^each_item.*定型コード/ })
      .waitFor();
    await expectNoOption(page.getByRole("option", { name: /要素を順に処理/ }));
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await page.getByText("保存済み", { exact: true }).waitFor();
    assert.equal(
      await readFile(join(worktree, path), "utf8"),
      files[path].replace("    \n", "    println 'personal'\n"),
    );
  });
});

test("組み込み候補を開いたまま別の語を入力し、Enter と Tab を押しても保存する本文を置き換えない", async () => {
  const path = "Typing.groovy";
  await withEditor("ja", path, async (page, worktree) => {
    await page.getByRole("button", { name: "定型コード", exact: true }).click();
    const manager = page.getByRole("region", {
      name: "定型コード",
      exact: true,
    });
    await manager.getByRole("button", { name: "新規登録" }).waitFor();
    await manager.getByRole("button", { name: "閉じる", exact: true }).click();

    const lines = codeLines(page);
    const each = page.getByRole("option", {
      name: /each_item.*要素を順に処理/,
    });
    const typeAfterOpeningCandidates = async (
      line: number,
      key: "Tab" | "Enter",
    ) => {
      await lines.nth(line).click();
      await page.keyboard.press("End");
      await page.keyboard.press("Control+Alt+Space");
      await each.waitFor();
      await page.keyboard.type("println");
      await page.keyboard.press(key);
    };
    await typeAfterOpeningCandidates(2, "Tab");
    await page.keyboard.insertText("'tab'");
    await typeAfterOpeningCandidates(1, "Enter");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await page.getByText("保存済み", { exact: true }).waitFor();
    assert.equal(
      await readFile(join(worktree, path), "utf8"),
      "def report() {\n    println\n    \n    println 'tab'\n}\n",
    );
  });
});

test("別画面で同名の定型コードを登録すると、すでに開いている編集画面でもその登録を使う", async () => {
  const path = "Example.groovy";
  await withEditor("ja", path, async (page, worktree) => {
    await page.getByRole("button", { name: "定型コード", exact: true }).click();
    const manager = page.getByRole("region", {
      name: "定型コード",
      exact: true,
    });
    await manager.getByRole("button", { name: "新規登録" }).waitFor();
    await manager.getByRole("button", { name: "閉じる", exact: true }).click();

    const other = await page.context().newPage();
    other.setDefaultTimeout(8_000);
    try {
      await other.goto(new URL("../dist/index.html", import.meta.url).href);
      await other
        .getByRole("button", { name: "定型コード", exact: true })
        .click();
      const otherManager = other.getByRole("region", {
        name: "定型コード",
        exact: true,
      });
      await otherManager.getByRole("button", { name: "新規登録" }).click();
      await otherManager
        .getByRole("textbox", { name: "短い名前" })
        .fill("each_item");
      await otherManager
        .getByRole("textbox", { name: "定型コードの本文" })
        .fill("println 'new elsewhere'");
      await otherManager.getByRole("button", { name: "登録する" }).click();
      await otherManager
        .getByRole("button", { name: "編集 · each_item" })
        .waitFor();
    } finally {
      await other.close();
    }

    await codeLines(page).nth(2).click();
    await page.keyboard.press("End");
    await page.keyboard.insertText("each_item");
    await page.keyboard.press("Control+Alt+Space");
    await page.getByRole("option", { name: /each_item/ }).waitFor();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await page.getByText("保存済み", { exact: true }).waitFor();
    assert.equal(
      await readFile(join(worktree, path), "utf8"),
      files[path].replace("    \n", "    println 'new elsewhere'\n"),
    );
  });
});

test("Esc や管理画面への移動で読込中の候補を取り消し、開き直した候補は詳細を見てクリックできる", async () => {
  await withEditor("ja", "Example.groovy", async (page) => {
    const snippets = page.getByRole("button", {
      name: "定型コード",
      exact: true,
    });
    const manager = page.getByRole("region", {
      name: "定型コード",
      exact: true,
    });
    const close = manager.getByRole("button", { name: "閉じる", exact: true });
    await snippets.click();
    await manager.getByRole("button", { name: "新規登録" }).waitFor();
    await close.click();
    const line = codeLines(page).nth(2);
    const each = page.getByRole("option", {
      name: /each_item.*要素を順に処理/,
    });

    for (const cancel of ["escape", "manager"] as const) {
      await line.click();
      await page.keyboard.press("End");
      await page.evaluate(holdNextSnippetRead);
      await page.keyboard.press("Control+Alt+Space");
      await page.waitForFunction(
        () => document.documentElement.dataset.groovySnippetRead === "held",
      );
      if (cancel === "escape") {
        await page.keyboard.press("Escape");
      } else {
        await snippets.click();
        await close.click();
        await page
          .locator('.gc-file-host [role="textbox"]:focus')
          .waitFor({ state: "attached" });
      }
      await page.evaluate(() => {
        delete document.documentElement.dataset.groovySnippetRead;
        window.dispatchEvent(new Event("release-groovy-snippet-read"));
      });
      await expectNoOption(each);
      await page.keyboard.press("Tab");
      await line.filter({ hasText: /^\s*$/ }).waitFor();
    }

    await page.evaluate(() => {
      const open = indexedDB.open;
      indexedDB.open = function (name, version) {
        if (name !== "grove-code-snippets")
          return open.call(this, name, version);
        indexedDB.open = open;
        throw new DOMException("Storage unavailable", "SecurityError");
      };
    });
    await page.keyboard.press("Control+Alt+Space");
    await expectNoOption(each);
    await snippets.click();
    await manager.getByText("定型コードを読み込めませんでした。").waitFor();
    await manager.getByRole("button", { name: "再試行" }).click();
    await manager.getByRole("button", { name: "新規登録" }).waitFor();
    await close.click();

    await line.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText("each");
    await page.keyboard.press("Control+Alt+Space");
    await each.waitFor();
    await page.keyboard.press("Control+Space");
    await page
      .locator(".suggest-details")
      .getByText(/items\.each \{ item ->/)
      .waitFor();
    await each.click();
    await line.filter({ hasText: /items\.each\s+\{\s+item\s+->/ }).waitFor();
  });
});
