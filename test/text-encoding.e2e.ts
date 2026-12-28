import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

test("ファイル一覧から文字コードを指定し、実ファイルのバイト列を保ったまま本文を読む", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-text-encoding-"));
  const previousWorktrees = process.env.ADE_WORKTREES;
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  const screenshots = process.env.GROVE_TEXT_ENCODING_SCREENSHOTS;
  try {
    await mkdir(repository);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    const fixtures = {
      "ambiguous.txt": Buffer.from([0xc2, 0xa9]),
      "broken.txt": Buffer.from([0x93, 0xfa, 0x81]),
      "refresh.txt": Buffer.from("before refresh\n"),
      "removed.txt": Buffer.from([0x93, 0xfa]),
      "shift-jis.txt": Buffer.from([0xfb, 0xfc, 0x93, 0x87, 0x0a]),
      "utf-16.txt": Buffer.from([0xfe, 0xff, 0x65, 0xe5, 0x67, 0x2c, 0, 0x0a]),
    };
    for (const [path, bytes] of Object.entries(fixtures))
      await writeFile(join(repository, path), bytes);
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "初期版");
    const session = await service.api.create(repository, "文章の確認");
    const handlers = {
      ...service.api,
      flushDraftStorage: () => {},
      reloadRenderer: async () => {},
      setDialogLanguage: () => {},
      pluginCatalog: async () => "",
      choose: async () => undefined,
      terminal: async () => {},
      input: () => {},
      terminalDrained: () => {},
    };

    const browser = await launchChromium();
    try {
      for (const locale of ["ja", "en"] as const) {
        const labels = (ja: string, en: string) => (locale === "ja" ? ja : en);
        const page = await browser.newPage({
          viewport:
            locale === "ja"
              ? { width: 1360, height: 840 }
              : { width: 880, height: 760 },
        });
        page.setDefaultTimeout(8_000);
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        let writeRequests = 0;
        let pauseRefreshRead = false;
        const readStarted = deferred<void>();
        const resumeRead = deferred<void>();
        await page.exposeFunction(
          "invoke",
          async (method: string, ...args: unknown[]) => {
            if (method === "write") writeRequests++;
            const result = await dispatchDesktopRequest(handlers, method, args);
            if (
              pauseRefreshRead &&
              method === "readWithEncoding" &&
              args[1] === "refresh.txt"
            ) {
              pauseRefreshRead = false;
              readStarted.resolve();
              await resumeRead.promise;
            }
            return result;
          },
        );
        await page.addInitScript(
          ({ id, language }) => {
            localStorage.setItem("current", JSON.stringify(id));
            localStorage.setItem("grove.locale", language);
            window.grove = { invoke: window.invoke, on: () => () => {} };
          },
          { id: session.id, language: locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        await page
          .getByRole("button", {
            name: labels("ファイル", "Files"),
            exact: true,
          })
          .click();
        const files = page.getByRole("region", {
          name: labels("ファイル一覧", "Files"),
          exact: true,
        });
        await files
          .getByRole("button", { name: "broken.txt", exact: true })
          .click();
        const shiftJis = page.getByRole("button", {
          name: "Shift_JIS (Windows-31J)",
          exact: true,
        });
        await shiftJis.focus();
        await page.keyboard.press("Enter");
        await page
          .getByRole("alert")
          .filter({
            hasText: labels(
              "指定した文字コードのテキストとして読み込めません。",
              "Could not read this file as text in the selected encoding.",
            ),
          })
          .waitFor();
        assert(
          await shiftJis.evaluate(
            (button) => button === document.activeElement,
          ),
        );
        if (screenshots)
          await page.screenshot({
            path: join(screenshots, `encoding-error-${locale}.png`),
          });

        const path = locale === "ja" ? "shift-jis.txt" : "utf-16.txt";
        await files.getByRole("button", { name: path, exact: true }).click();
        const encoding =
          locale === "ja"
            ? shiftJis
            : page.getByRole("button", {
                name: "UTF-16 (with BOM)",
                exact: true,
              });
        await encoding.focus();
        await page.keyboard.press("Enter");
        const expected = locale === "ja" ? "髙島" : "日本";
        const editor = page.locator(".gc-file-host");
        const readOnlyLine = editor.getByText(expected, { exact: true });
        await readOnlyLine.waitFor();
        await page
          .getByText(labels("読み取り専用", "Read only"), { exact: true })
          .waitFor();
        assert(
          await editor.evaluate((host) =>
            host.contains(document.activeElement),
          ),
        );
        await page.keyboard.type("change");
        await page.keyboard.press("Control+s");
        assert.equal(await readOnlyLine.textContent(), expected);
        assert.equal(writeRequests, 0);
        assert.equal(
          await page
            .getByRole("button", { name: labels("保存", "Save"), exact: true })
            .count(),
          0,
        );
        const worktreeFile = join(session.cwd, path);
        assert.deepEqual(await readFile(worktreeFile), fixtures[path]);
        if (screenshots)
          await page.screenshot({
            path: join(screenshots, `encoding-preview-${locale}.png`),
          });

        await writeFile(worktreeFile, "updated UTF-8\n");
        await page
          .getByRole("button", {
            name: labels("UTF-8 で開く", "Open as UTF-8"),
            exact: true,
          })
          .click();
        await editor.getByText(/updated\s+UTF-8/).waitFor();
        await page
          .getByRole("button", { name: labels("保存", "Save"), exact: true })
          .waitFor();
        await page
          .getByText(labels("保存済み", "Saved"), { exact: true })
          .waitFor();
        assert.deepEqual(
          await readFile(join(repository, path)),
          fixtures[path],
        );
        if (screenshots)
          await page.screenshot({
            path: join(screenshots, `encoding-choice-${locale}.png`),
          });
        if (locale === "ja") {
          await files
            .getByRole("button", { name: "ambiguous.txt", exact: true })
            .click();
          const choice = page.getByRole("combobox", { name: "文字コード" });
          await editor.getByText("©", { exact: true }).waitFor();
          await page.getByText("保存済み", { exact: true }).waitFor();
          await editor.getByText("©", { exact: true }).click();
          await page.keyboard.press("End");
          await page.keyboard.type("draft");
          await editor.getByText("©draft", { exact: true }).waitFor();
          await page.getByText(/^未保存(・下書きあり)?$/).waitFor();
          assert(await choice.isDisabled());
          await page.keyboard.press("Control+z");
          await editor.getByText("©", { exact: true }).waitFor();
          const encodingFailure = page.getByText(
            /指定した文字コードのテキストとして読み込めません/,
          );
          await choice.selectOption({ label: "UTF-16（BOM 付き）" });
          await encodingFailure.waitFor();
          await page
            .locator(".grove-code")
            .getByRole("alert")
            .filter({
              hasText: "指定した文字コード",
            })
            .waitFor();
          if (screenshots)
            await page.screenshot({
              path: join(screenshots, "encoding-inline-error-ja.png"),
            });
          await editor.getByText("©", { exact: true }).waitFor();
          await files
            .getByRole("button", { name: "broken.txt", exact: true })
            .click();
          await encodingFailure.waitFor({ state: "hidden" });
          await files
            .getByRole("button", { name: "ambiguous.txt", exact: true })
            .click();
          await editor.getByText("©", { exact: true }).waitFor();
          await page.getByText("保存済み", { exact: true }).waitFor();
          await choice.selectOption({ label: "UTF-16（BOM 付き）" });
          await encodingFailure.waitFor();
          await choice.selectOption({ label: "Shift_JIS (Windows-31J)" });
          await editor.getByText("ﾂｩ", { exact: true }).waitFor();
          await encodingFailure.waitFor({ state: "hidden" });
          await page.getByText("読み取り専用", { exact: true }).waitFor();
          assert.deepEqual(
            await readFile(join(session.cwd, "ambiguous.txt")),
            fixtures["ambiguous.txt"],
          );
          assert.equal(writeRequests, 0);

          await files
            .getByRole("button", { name: "refresh.txt", exact: true })
            .click();
          await editor.getByText(/before\s+refresh/).waitFor();
          await page.getByText("保存済み", { exact: true }).waitFor();
          pauseRefreshRead = true;
          await choice.selectOption({ label: "Shift_JIS (Windows-31J)" });
          await Promise.race([
            readStarted.promise,
            new Promise<never>((_, reject) => {
              setTimeout(
                () =>
                  reject(Error("文字コードの読み直しが始まりませんでした。")),
                8_000,
              ).unref();
            }),
          ]);
          try {
            await writeFile(
              join(session.cwd, "refresh.txt"),
              "after refresh\n",
            );
            await page.getByTitle("変更を再読み込み", { exact: true }).click();
            await editor.getByText(/after\s+refresh/).waitFor();
            await page.getByText("読み取り専用", { exact: true }).waitFor();
          } finally {
            resumeRead.resolve();
          }
        }

        await files
          .getByRole("button", { name: "removed.txt", exact: true })
          .click();
        await shiftJis.focus();
        const removedPath = join(session.cwd, "removed.txt");
        await rm(removedPath);
        await page.keyboard.press("Enter");
        const missingMessage = labels(
          "ファイルが見つかりません。元の場所に戻してから再試行してください。",
          "File not found. Restore it to its original location and try again.",
        );
        await page
          .getByRole("alert")
          .filter({ hasText: missingMessage })
          .waitFor();
        assert.equal(await page.getByText(/ENOENT/).count(), 0);
        const retry = page.getByRole("button", {
          name: labels("再試行", "Retry"),
          exact: true,
        });
        assert(
          await retry.evaluate((button) => button === document.activeElement),
        );
        assert.equal(await shiftJis.count(), 0);
        if (screenshots)
          await page.screenshot({
            path: join(screenshots, `encoding-retry-focus-${locale}.png`),
          });
        await writeFile(removedPath, fixtures["removed.txt"]);
        await page.keyboard.press("Enter");
        await editor.getByText("日", { exact: true }).waitFor();
        await page
          .getByText(labels("読み取り専用", "Read only"), { exact: true })
          .waitFor();
        await page
          .getByText(missingMessage, { exact: true })
          .waitFor({ state: "hidden" });
        assert.deepEqual(errors, []);
        await page.close();
      }
    } finally {
      await browser.close();
    }
  } finally {
    await service.shutdown();
    service.store.db.close();
    if (previousWorktrees === undefined) delete process.env.ADE_WORKTREES;
    else process.env.ADE_WORKTREES = previousWorktrees;
    await rm(scratch, { recursive: true, force: true });
  }
});
