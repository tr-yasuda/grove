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
import { dirname, join } from "node:path";
import { test } from "node:test";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

test("周辺のファイルを同じ作業ツリーでたどり、編集中の本文とレビューの位置を保つ", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "grove-nearby-files-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const folder = "src/ledger/import/validation";
  const current = `${folder}/current.txt`;
  const sharedName =
    "transaction-normalization-rules-for-the-accounting-import-".repeat(2);
  const eastName = sharedName + "east.txt";
  const westName = sharedName + "west.txt";
  const eastPath = `${folder}/${eastName}`;
  const westPath = `${folder}/${westName}`;
  const reviewBase =
    "current buffer\n" +
    Array.from(
      { length: 240 },
      (_, index) => `source line ${index + 1}\n`,
    ).join("");
  const reviewLine = "review version 140";

  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  const browser = await launchChromium();
  let holdWrite = false;
  let useLargeFolder = false;
  let releaseInspection = deferred<void>();
  const releaseWrite = deferred<void>();
  try {
    mkdirSync(join(repository, folder), { recursive: true });
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    for (const [path, text] of [
      [current, reviewBase],
      [eastPath, "east destination\n"],
      [westPath, "west destination\n"],
      [`${folder}/z-fixtures/sample.txt`, "nested sample\n"],
      [`${folder}/word gap.txt`, "one space\n"],
      [`${folder}/word  gap.txt`, "two spaces\n"],
      [`${folder}-other/decoy.txt`, "different folder\n"],
    ]) {
      mkdirSync(dirname(join(repository, path)), { recursive: true });
      writeFileSync(join(repository, path), text);
    }
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.api.create(repository, "会計処理");
    const nestedWorktreeRoot = Array.from(
      { length: 15 },
      (_, index) => `directory-${index}-${"nested-worktree-path-".repeat(7)}`,
    );
    process.env.ADE_WORKTREES = join(scratch, ...nestedWorktreeRoot, "trees");
    const otherSession = await service.api.create(repository, session.name);
    writeFileSync(
      join(session.cwd, current),
      reviewBase.replace("source line 140", reviewLine),
    );
    writeFileSync(
      join(otherSession.cwd, eastPath),
      "destination in the other worktree\n",
    );
    writeFileSync(
      join(otherSession.cwd, folder, "only-in-other-worktree.txt"),
      "other worktree only\n",
    );
    const page = await browser.newPage({
      viewport: { width: 860, height: 640 },
    });
    page.setDefaultTimeout(8_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let westReads = 0;
    await page.exposeFunction(
      "invoke",
      async (method: string, ...args: unknown[]) => {
        if (method === "readEditorText" && args[1] === westPath) westReads++;
        if (method === "write" && holdWrite) await releaseWrite.promise;
        if (method === "inspect" && args[0] === otherSession.id) {
          await releaseInspection.promise;
          const actual = await service.api.inspect(otherSession.id);
          if (useLargeFolder)
            return {
              ...actual,
              files: actual.files.concat(
                Array.from({ length: 100_000 }, (_, index) => {
                  const prefix = index < 50_000 ? "a" : "z";
                  const name = String(index).padStart(5, "0");
                  const tail =
                    index === 0 || index === 99_999 ? "-" + sharedName : "";
                  return `${folder}/${prefix}${name}${tail}.txt`;
                }),
              ),
            };
          return actual;
        }
        const operation: unknown =
          Object.hasOwn(service.api, method) &&
          Reflect.get(service.api, method);
        assert(typeof operation === "function", method);
        return Reflect.apply(operation, service.api, args);
      },
    );
    await page.addInitScript(
      ({ id, path }) => {
        if (localStorage.getItem("current") === null) {
          localStorage.setItem("current", JSON.stringify(id));
          localStorage.setItem("editing", "true");
          localStorage.setItem("selected", JSON.stringify(path));
        }
        window.grove = {
          invoke: window.invoke,
          on: (notify) => {
            const onCheckpoint = () => notify(id);
            window.addEventListener("test-worktree-checkpoint", onCheckpoint);
            return () =>
              window.removeEventListener(
                "test-worktree-checkpoint",
                onCheckpoint,
              );
          },
        };
      },
      { id: session.id, path: current },
    );
    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    const editor = page.locator('.gc-file-host[aria-busy="false"]');
    await editor
      .locator(".view-line")
      .getByText("current buffer", { exact: true })
      .waitFor();

    await page.getByTestId("settings").click();
    await page
      .getByRole("textbox", { name: "周辺のファイルを開く", exact: true })
      .press("Control+Alt+o");
    await page.keyboard.press("Escape");

    const files = page.getByRole("region", {
      name: "ファイル一覧",
      exact: true,
    });
    await files
      .getByRole("button", { name: current, exact: true })
      .press("ArrowLeft");
    const sidebarFolder = files.getByRole("button", {
      name: `フォルダー ${folder}/`,
      exact: true,
    });
    await sidebarFolder.waitFor();

    const pathEntry = page.getByRole("button", {
      name: `周辺のファイルを開く · ${current}`,
      exact: true,
    });
    await pathEntry.press("Enter");
    const nearby = page.getByRole("dialog", {
      name: "周辺のファイルを開く",
      exact: true,
    });
    await nearby.getByText(session.name, { exact: true }).waitFor();
    await nearby.getByText(session.cwd, { exact: true }).waitFor();
    await nearby.getByText(folder + "/", { exact: true }).waitFor();
    assert.equal(await sidebarFolder.isVisible(), true);
    assert.equal(
      await editor
        .locator(".view-line")
        .getByText("current buffer", { exact: true })
        .isVisible(),
      true,
    );

    await page.keyboard.press("ArrowLeft");
    await nearby.getByText("src/ledger/import/", { exact: true }).waitFor();
    const thisFolder = nearby.getByRole("button", {
      name: `フォルダー ${folder}/`,
      exact: true,
    });
    assert(
      await thisFolder.evaluate((button) => button === document.activeElement),
    );
    await page.keyboard.press("ArrowRight");
    const nestedFolder = nearby.getByRole("button", {
      name: `フォルダー ${folder}/z-fixtures/`,
      exact: true,
    });
    await nestedFolder.press("Enter");
    await nearby.getByText(folder + "/z-fixtures/", { exact: true }).waitFor();
    await nearby
      .getByRole("button", {
        name: `${folder}/z-fixtures/sample.txt`,
        exact: true,
      })
      .waitFor();
    assert.equal(
      await nearby
        .getByRole("button", {
          name: `${folder}-other/decoy.txt`,
          exact: true,
        })
        .count(),
      0,
    );
    await nearby
      .getByRole("button", { name: "親フォルダーに戻る", exact: true })
      .press("Enter");
    assert(
      await nestedFolder.evaluate(
        (button) => button === document.activeElement,
      ),
    );
    assert.equal(await sidebarFolder.isVisible(), true);
    await nearby.getByRole("button", { name: current, exact: true }).focus();

    for (const [name, path] of [
      [eastName, eastPath],
      [westName, westPath],
    ]) {
      await page.keyboard.press("ArrowDown");
      const row = nearby.getByRole("button", { name: path, exact: true });
      assert(await row.evaluate((button) => button === document.activeElement));
      assert(
        await row.getByText(name, { exact: true }).evaluate((label) => {
          const text = label.firstChild;
          if (!text?.textContent) return false;
          const end = text.textContent.length;
          const suffix = document.createRange();
          suffix.setStart(text, end - 8);
          suffix.setEnd(text, end);
          const suffixRect = suffix.getBoundingClientRect();
          const rowRect = label.parentElement!.getBoundingClientRect();
          return (
            suffixRect.right <= rowRect.right &&
            suffixRect.bottom <= rowRect.bottom &&
            label.scrollWidth <= label.clientWidth + 1
          );
        }),
        `${name} の末尾がホバーせずに見える`,
      );
    }
    const screenshots = process.env.GROVE_NEARBY_FILE_SCREENSHOTS;
    if (screenshots) await page.screenshot({ path: `${screenshots}-ja.png` });
    await page.keyboard.press("Enter");
    await nearby.waitFor({ state: "hidden" });
    await editor
      .locator(".view-line")
      .getByText("west destination", { exact: true })
      .waitFor();
    await editor.locator(":focus").waitFor({ state: "attached" });
    await page.keyboard.insertText("opened ");
    await editor
      .locator(".view-line")
      .getByText("opened west destination", { exact: true })
      .waitFor();
    const save = page.getByRole("button", { name: "保存", exact: true });
    await page.keyboard.press("Control+s");
    await save.and(page.locator(":disabled")).waitFor();
    const savedWest = "opened west destination\n";
    assert.equal(readFileSync(join(session.cwd, westPath), "utf8"), savedWest);
    const readsBeforeReselection = westReads;
    const westEntry = page.getByRole("button", {
      name: `周辺のファイルを開く · ${westPath}`,
      exact: true,
    });
    await westEntry.press("Enter");
    await nearby.waitFor();
    await page.keyboard.press("Enter");
    await nearby.waitFor({ state: "hidden" });
    assert.equal(
      westReads,
      readsBeforeReselection,
      "表示中のファイルを選び直しても読み直さない",
    );
    assert(
      await westEntry.evaluate((button) => button === document.activeElement),
    );

    await editor
      .locator(".view-line")
      .getByText("opened west destination", { exact: true })
      .click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(" draft");
    await westEntry.press("Enter");
    let leaveQuestion = "";
    page.once("dialog", async (confirmation) => {
      leaveQuestion = confirmation.message();
      await confirmation.dismiss();
    });
    await nearby
      .getByRole("button", { name: eastPath, exact: true })
      .press("Enter");
    assert.match(leaveQuestion, /未保存の変更があります/);
    await nearby.waitFor();
    await page.keyboard.press("Escape");
    await editor
      .locator(".view-line")
      .getByText("opened west destination draft", { exact: true })
      .waitFor();
    assert.equal(readFileSync(join(session.cwd, westPath), "utf8"), savedWest);

    holdWrite = true;
    await save.click();
    await page.getByRole("button", { name: "保存中…", exact: true }).waitFor();
    await westEntry.press("Enter");
    await nearby
      .getByRole("button", { name: eastPath, exact: true })
      .press("Enter");
    await nearby.getByText(/保存が完了してから移動してください/).waitFor();
    await page.keyboard.press("Escape");
    assert.equal(readFileSync(join(session.cwd, westPath), "utf8"), savedWest);
    releaseWrite.resolve();
    await save.and(page.locator(":disabled")).waitFor();
    assert.equal(
      readFileSync(join(session.cwd, westPath), "utf8"),
      "opened west destination draft\n",
    );
    await page.getByRole("button", { name: "変更 2", exact: true }).click();
    const changedFiles = page.getByRole("region", {
      name: "変更ファイル",
      exact: true,
    });
    const reviewedFile = changedFiles.getByRole("button", {
      name: `変更 ${current}`,
      exact: true,
    });
    await reviewedFile.click();
    await page.getByText("変更 1 か所", { exact: true }).waitFor();
    await page
      .getByRole("button", { name: "次の変更箇所", exact: true })
      .click();
    const line = page
      .locator(".modified-in-monaco-diff-editor .view-line")
      .getByText(reviewLine, { exact: true });
    await line.waitFor();
    const reviewFocus = await page.evaluateHandle(() => document.activeElement);
    const reviewPosition = await line.boundingBox();
    assert(reviewPosition);
    await page.keyboard.press("Control+Shift+p");
    const commands = page.getByRole("combobox", { name: "コマンドパレット" });
    await commands.fill("周辺のファイルを開く");
    await page.getByRole("option", { name: /周辺のファイルを開く/ }).waitFor();
    await commands.press("Enter");
    await nearby.getByText(".", { exact: true }).waitFor();
    const sourceFolder = nearby.getByRole("button", {
      name: "フォルダー src/",
      exact: true,
    });
    assert(
      await sourceFolder.evaluate(
        (button) => button === document.activeElement,
      ),
    );
    await page.keyboard.press("ArrowRight");
    await nearby.getByText("src/", { exact: true }).waitFor();
    await page.keyboard.press("Control+Tab");
    await nearby.getByText(session.cwd, { exact: true }).waitFor();
    assert.equal(
      await nearby.getByText(otherSession.cwd, { exact: true }).count(),
      0,
    );
    await page.keyboard.press("Escape");
    await nearby.waitFor({ state: "hidden" });
    await reviewedFile.and(page.locator('[aria-current="true"]')).waitFor();
    assert(
      await reviewFocus.evaluate((node) => node === document.activeElement),
    );
    assert.deepEqual(await line.boundingBox(), reviewPosition);

    await page.keyboard.press("Control+Alt+o");
    await nearby.getByText(".", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+Tab");
    await page.keyboard.press("Control+Alt+o");
    await nearby.getByText(otherSession.cwd, { exact: true }).waitFor();
    await nearby.getByText("ファイル一覧を確認中…", { exact: true }).waitFor();
    releaseInspection.resolve();
    await nearby
      .getByRole("button", { name: "フォルダー src/", exact: true })
      .and(page.locator(":focus"))
      .waitFor();
    for (const directory of [
      "src/",
      "src/ledger/",
      "src/ledger/import/",
      folder + "/",
    ]) {
      await nearby
        .getByRole("button", { name: `フォルダー ${directory}`, exact: true })
        .press("ArrowRight");
    }
    await nearby
      .getByRole("button", {
        name: `${folder}/only-in-other-worktree.txt`,
        exact: true,
      })
      .waitFor();
    const oldFirst = nearby.getByRole("button", { name: current, exact: true });
    await oldFirst.and(page.locator(":focus")).waitFor();

    let checkpointTime = Date.now();
    async function publishWorktreeChange() {
      service.store.point(
        otherSession.id,
        otherSession.base,
        "After",
        checkpointTime++,
      );
      await page.evaluate(() =>
        window.dispatchEvent(new Event("test-worktree-checkpoint")),
      );
    }
    const addedPath = `${folder}/00-added-first.txt`;
    writeFileSync(join(otherSession.cwd, addedPath), "added first\n");
    await publishWorktreeChange();
    const addedFirst = nearby.getByRole("button", {
      name: addedPath,
      exact: true,
    });
    await addedFirst.waitFor();
    await page.keyboard.press("Tab");
    await nearby
      .locator("section")
      .getByRole("button", { name: "閉じる", exact: true })
      .and(page.locator(":focus"))
      .waitFor();
    await page.keyboard.press("Shift+Tab");
    await oldFirst.and(page.locator(":focus")).waitFor();
    rmSync(join(otherSession.cwd, current));
    await publishWorktreeChange();
    await oldFirst.waitFor({ state: "detached" });
    await addedFirst.and(page.locator(":focus")).waitFor();
    await page.keyboard.press("ArrowDown");
    await nearby
      .getByRole("button", {
        name: `${folder}/only-in-other-worktree.txt`,
        exact: true,
      })
      .and(page.locator(":focus"))
      .waitFor();
    await nearby
      .getByRole("button", { name: eastPath, exact: true })
      .press("Enter");
    await nearby.waitFor({ state: "hidden" });
    await editor
      .locator(".view-line")
      .getByText("destination in the other worktree", { exact: true })
      .waitFor();
    const activeEditor = editor.locator(":focus");
    await activeEditor.dispatchEvent("compositionstart");
    await page.keyboard.press("Control+Alt+o");
    assert.equal(await nearby.isVisible(), false);
    await activeEditor.dispatchEvent("compositionend");
    await page.keyboard.press("Control+Alt+o");
    const openEast = nearby.getByRole("button", {
      name: eastPath,
      exact: true,
    });
    await openEast.waitFor();
    for (const key of ["Enter", "Escape", " "]) {
      assert(
        await openEast.evaluate((button, key) => {
          const composingKey = new KeyboardEvent("keydown", {
            key,
            isComposing: true,
            bubbles: true,
            cancelable: true,
          });
          return (
            !button.dispatchEvent(composingKey) &&
            button === document.activeElement
          );
        }, key),
        `IME の変換中の ${key} は一覧を操作しない`,
      );
    }
    await nearby.getByText(otherSession.cwd, { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await nearby.waitFor({ state: "hidden" });
    await activeEditor.waitFor({ state: "attached" });

    useLargeFolder = true;
    await publishWorktreeChange();
    await page.keyboard.press("Control+Alt+o");
    await openEast.and(page.locator(":focus")).waitFor();
    await nearby.getByText(/100,0[0-9]{2} 件/).waitFor();
    assert((await nearby.getByRole("listitem").count()) <= 80);
    await page.keyboard.press("Home");
    await nearby
      .getByRole("button", {
        name: "親フォルダーに戻る",
        exact: true,
      })
      .and(page.locator(":focus"))
      .waitFor();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    const firstLong = nearby.getByRole("button", {
      name: `${folder}/a00000-${sharedName}.txt`,
      exact: true,
    });
    await firstLong.and(page.locator(":focus")).waitFor();
    if (screenshots)
      await page.screenshot({ path: `${screenshots}-first.png` });
    await page.keyboard.press("Home");
    await page.keyboard.press("PageDown");
    await nearby
      .getByRole("button", {
        name: `${folder}/a00078.txt`,
        exact: true,
      })
      .and(page.locator(":focus"))
      .waitFor();
    await page.keyboard.press("ArrowUp");
    await nearby
      .getByRole("button", {
        name: `${folder}/a00077.txt`,
        exact: true,
      })
      .and(page.locator(":focus"))
      .waitFor();
    await page.keyboard.press("End");
    await nearby
      .getByRole("button", {
        name: `${folder}/z99999-${sharedName}.txt`,
        exact: true,
      })
      .and(page.locator(":focus"))
      .waitFor();
    if (screenshots) await page.screenshot({ path: `${screenshots}-last.png` });
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+Alt+o");
    await openEast.and(page.locator(":focus")).waitFor();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    const nextPage = nearby.getByRole("button", {
      name: "次のページ",
      exact: true,
    });
    await nextPage.and(page.locator(":focus")).waitFor();
    useLargeFolder = false;
    await publishWorktreeChange();
    await nextPage.waitFor({ state: "detached" });
    await openEast.and(page.locator(":focus")).waitFor();
    await page.keyboard.press("Escape");

    releaseInspection = deferred<void>();
    await page.setViewportSize({ width: 560, height: 670 });
    await page.getByTestId("settings").click();
    await page
      .getByRole("combobox", { name: "言語 / Language", exact: true })
      .selectOption("en");
    await page
      .getByRole("button", {
        name: `Open nearby files · ${eastPath}`,
        exact: true,
      })
      .waitFor();
    await page.getByTestId("settings").click();
    const binding = page.getByRole("textbox", {
      name: "Open nearby files",
      exact: true,
    });
    await binding.press("Control+Alt+b");
    assert.equal(await binding.inputValue(), "Ctrl+Alt+B");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+Alt+b");
    const english = page.getByRole("dialog", {
      name: "Open nearby files",
      exact: true,
    });
    const worktreeLabel = english.getByText(otherSession.cwd, { exact: true });
    await worktreeLabel.waitFor();
    assert(
      await worktreeLabel.evaluate((label) => {
        const text = label.firstChild;
        if (!text?.textContent) return false;
        const suffix = document.createRange();
        suffix.setStart(text, text.textContent.lastIndexOf("/") + 1);
        suffix.setEnd(text, text.textContent.length);
        const visible = label.parentElement!.getBoundingClientRect();
        const end = suffix.getBoundingClientRect();
        return end.left >= visible.left && end.right <= visible.right;
      }),
      "長い作業先のパスでも末尾の作業ツリー名が見える",
    );
    await english.getByText(folder + "/", { exact: true }).waitFor();
    await english
      .getByText("Checking the file list…", { exact: true })
      .waitFor();
    releaseInspection.resolve();
    await english
      .getByRole("button", { name: eastPath, exact: true })
      .and(page.locator(":focus"))
      .waitFor();
    const englishWest = english.getByRole("button", {
      name: westPath,
      exact: true,
    });
    await page.keyboard.press("ArrowDown");
    await englishWest.and(page.locator(":focus")).waitFor();
    const spaceWidths = await english
      .locator("button[aria-label]")
      .evaluateAll((buttons) =>
        buttons
          .filter((button) =>
            /^word  ?gap\.txt$/.test(
              button.querySelector("span")?.textContent ?? "",
            ),
          )
          .sort(
            (left, right) =>
              left.textContent!.length - right.textContent!.length,
          )
          .map(
            (button) =>
              button.querySelector("span")!.getBoundingClientRect().width,
          ),
      );
    assert.equal(spaceWidths.length, 2);
    assert(
      spaceWidths[1] > spaceWidths[0],
      "ファイル名の連続空白は画面でも区別できる",
    );
    if (screenshots) await page.screenshot({ path: `${screenshots}-en.png` });
    await page.keyboard.press("Escape");
    await english.waitFor({ state: "hidden" });
    await page.evaluate(() =>
      localStorage.setItem(
        "bindings",
        JSON.stringify({ Review: "Ctrl+Alt+O" }),
      ),
    );
    await page.reload();
    await page
      .getByRole("button", {
        name: `Open nearby files · ${eastPath}`,
        exact: true,
      })
      .waitFor();
    await page.getByTestId("settings").click();
    assert.equal(
      await page
        .getByRole("textbox", { name: "Review", exact: true })
        .inputValue(),
      "Ctrl+Alt+O",
    );
    assert.equal(
      await page
        .getByRole("textbox", { name: "Open nearby files", exact: true })
        .inputValue(),
      "",
    );
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+Alt+o");
    await page
      .getByRole("region", { name: "Changed files", exact: true })
      .waitFor();
    assert.equal(await english.isVisible(), false);
    assert.deepEqual(errors, []);
  } finally {
    releaseWrite.resolve();
    releaseInspection.resolve();
    await browser.close();
    await service.shutdown();
    service.store.db.close();
    rmSync(scratch, { recursive: true, force: true });
  }
});
