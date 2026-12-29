// Exercise visible controls and rendered output. Only Codex and the browser IPC
// adapter are substitutes; these are real Monaco models, workers and worktrees.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import { logger } from "../src/platform/logger.ts";
import type { Service } from "../src/service.ts";
import { pinnedPnpm, pnpmManagerLock } from "./fixtures/pnpmProject.ts";
export async function features(page: Page, service: Service, id: string) {
  const { cwd } = service.store.get(id);
  const write = (name: string, text: string | Buffer) =>
    writeFileSync(join(cwd, name), text);
  const files = {
    "readme.md":
      '# Grove Preview\n\n**仕様**\n\n<script>window.previewExecuted = true</script>\n<img src="file:///bad" onerror="alert(1)">',
    "query.sql":
      "CREATE TABLE sample(id int); INSERT INTO sample VALUES (101); SELECT * FROM sample;",
    "settings.yaml": "missing: [a,b",
    "eol.txt": "\uFEFF一行目\r\n次の行",
    "mixed.txt": "one\ntwo\r\nthree",
    "bad.json": '{ "invalid": }',
    "outline.json": '{"header":1,"amountDue":21}\n',
    "types.ts": 'const value: number = "wrong";',
    "example.xml": "<top></other>",
    "app.toml": "name = [",
    "pnpm-lock.yaml": pnpmManagerLock,
    "package.json": JSON.stringify({
      packageManager: pinnedPnpm,
      scripts: { check: 'node -e "process.stdout.write(String(6*7))"' },
    }),
    "sample.png": Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
    "Example.java": "class Example { int value = ; }",
  };
  for (const [f, text] of Object.entries(files)) write(f, text);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page.reload();
  await page.getByTestId("prompt").waitFor();
  // Do not interleave two separate Playwright key RPCs with Monaco startup.
  await page.locator(".work .monaco-editor .view-lines").first().waitFor();
  const open = async (file: string) => {
    await page.keyboard.press("Shift");
    await page.keyboard.press("Shift");
    await page.getByTestId("search").fill(file);
    await page
      .locator(".results .selected")
      .filter({ hasText: file })
      .waitFor();
    await page.keyboard.press("Enter");
    await page.locator(".work .tabs").filter({ hasText: file }).waitFor();
  };
  await open("readme.md");
  await button("プレビュー").click();
  await page
    .locator(".document-preview h1")
    .filter({ hasText: "Grove Preview" })
    .waitFor();
  assert.equal(
    await page
      .locator(".document-preview script,.document-preview img")
      .count(),
    0,
  );
  assert.equal(
    await page.evaluate(() => !!Reflect.get(window, "previewExecuted")),
    false,
  );
  await open("query.sql");
  await button("一時DBで実行").click();
  await page
    .locator(".document-preview td")
    .filter({ hasText: "101" })
    .waitFor();
  for (const file of [
    "settings.yaml",
    "app.toml",
    "example.xml",
    "bad.json",
    "types.ts",
    "Example.java",
  ]) {
    await open(file);
    if (file.endsWith(".java")) await button("構文検査").click();
    else
      await page
        .getByTestId("issues")
        .filter({ hasText: /問題 [1-9]/ })
        .click();
    const issue = page.locator(".issues button").first();
    await issue.waitFor();
    if (file === "types.ts") assert.match(await issue.innerText(), /number/);
    await issue.click();
  }
  await page.keyboard.press("ControlOrMeta+a");
  const wideSource = `public class Example {${" ".repeat(130)}int count = "two"; }`;
  await page.keyboard.insertText(wideSource);
  await button("型検査").click();
  const mismatch = page.locator(".issues button").filter({ hasText: /String/ });
  await mismatch.waitFor();
  assert.equal(
    await mismatch.locator("small").innerText(),
    `1:${wideSource.indexOf('"two"') + 1}`,
  );
  await mismatch.click();
  await page.waitForFunction(() => {
    const editor = document
      .querySelector(".gc-host .monaco-editor")
      ?.getBoundingClientRect();
    const cursor = document
      .querySelector(".gc-host .cursors-layer .cursor")
      ?.getBoundingClientRect();
    return (
      editor &&
      cursor &&
      cursor.width > 0 &&
      cursor.left >= editor.left &&
      cursor.right <= editor.right
    );
  });
  await page.keyboard.press("ControlOrMeta+a");
  const longSource = `public class Example {${" ".repeat(12000)}int count = "two"; }`;
  await page.keyboard.insertText(longSource);
  await button("型検査").click();
  const distant = page
    .locator(".issues button")
    .filter({ hasText: `1:${longSource.indexOf('"two"') + 1}` });
  await distant.click();
  await distant.locator("code").filter({ hasText: /two/ }).waitFor();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("public class Example { int count = 2; }");
  await mismatch.waitFor({ state: "hidden" });
  await button("型検査").click();
  await page.locator(".issues output").filter({ hasText: /JDK/ }).waitFor();
  assert.equal(await page.locator(".issues button").count(), 0);
  assert.equal(
    readFileSync(join(cwd, "Example.java"), "utf8"),
    files["Example.java"],
  );
  await button("保存").click();
  await page.locator(".gc-bar").filter({ hasText: "保存済み" }).waitFor();
  assert.match(await page.locator(".issues").innerText(), /JDK/);

  await open("mixed.txt");
  await page.getByText("改行混在", { exact: true }).waitFor();
  const endings = page.getByRole("combobox", { name: "改行コード" });
  assert.equal(await endings.count(), 0);
  const readyEditor = page.locator('.grove-code .gc-host[aria-busy="false"]');
  await readyEditor.waitFor();
  await readyEditor.click();
  await page.keyboard.type("x");
  await page.keyboard.press("ControlOrMeta+z");
  await page.locator(".gc-bar").filter({ hasText: "保存済み" }).waitFor();
  await open("eol.txt");
  await open("mixed.txt");
  await readyEditor.waitFor();
  assert.equal(await button("下書きを復元").count(), 0);
  assert.equal(
    readFileSync(join(cwd, "mixed.txt"), "utf8"),
    files["mixed.txt"],
  );
  await open("eol.txt");
  await endings.waitFor();
  assert.equal(await endings.inputValue(), "CRLF");
  await endings.selectOption("LF");
  assert.equal(readFileSync(join(cwd, "eol.txt"), "utf8"), files["eol.txt"]);
  await page.keyboard.press("ControlOrMeta+z");
  await page.locator(".gc-bar").filter({ hasText: "保存済み" }).waitFor();
  assert.equal(await endings.inputValue(), "CRLF");
  await endings.selectOption("LF");
  await page.locator(".gc-bar").filter({ hasText: "下書きあり" }).waitFor();
  page.once("dialog", (dialog) => dialog.accept());
  await page.reload();
  await button("下書きを復元").click();
  assert.equal(await endings.inputValue(), "LF");
  await button("保存").click();
  await page.locator(".gc-bar").filter({ hasText: "保存済み" }).waitFor();
  assert.equal(
    readFileSync(join(cwd, "eol.txt"), "utf8"),
    "\uFEFF一行目\n次の行",
  );
  await endings.selectOption("CRLF");
  await page.locator(".gc-bar").filter({ hasText: "下書きあり" }).waitFor();
  page.once("dialog", (dialog) => dialog.accept());
  await page.reload();
  await button("下書きを復元").click();
  await page.keyboard.press("ControlOrMeta+z");
  await page.locator(".gc-bar").filter({ hasText: "保存済み" }).waitFor();
  assert.equal(await endings.inputValue(), "LF");
  await endings.selectOption("CRLF");
  await button("保存").click();
  await page.locator(".gc-bar").filter({ hasText: "保存済み" }).waitFor();
  assert.equal(readFileSync(join(cwd, "eol.txt"), "utf8"), files["eol.txt"]);
  await open("outline.json");
  const outline = page.locator(".quick-input-widget");
  const amountDue = outline.getByRole("option", { name: /amountDue/ });
  await button("ファイル構造").click();
  await amountDue.waitFor();
  await page.keyboard.press("Escape");
  await outline.waitFor({ state: "hidden" });
  const formatting = await page.evaluateHandle(() => {
    const postMessage = Worker.prototype.postMessage;
    let applyFormat: (() => void) | undefined;
    Worker.prototype.postMessage = function (
      this: Worker,
      message: unknown,
      ...options: unknown[]
    ) {
      // Monaco 0.58 sends language service calls as $fmr requests.
      if (
        message &&
        typeof message === "object" &&
        "method" in message &&
        message.method === "$fmr" &&
        "args" in message &&
        Array.isArray(message.args) &&
        message.args[0] === "format"
      ) {
        applyFormat = () =>
          Reflect.apply(postMessage, this, [message, ...options]);
        return;
      }
      Reflect.apply(postMessage, this, [message, ...options]);
    };
    return {
      get pending() {
        return !!applyFormat;
      },
      release() {
        Worker.prototype.postMessage = postMessage;
        const apply = applyFormat;
        applyFormat = undefined;
        apply?.();
      },
    };
  });
  try {
    await button("整形").click();
    await page.waitForFunction((format) => format.pending, formatting);
    await button("ファイル構造").click();
    await amountDue.waitFor();
  } finally {
    await formatting.evaluate((format) => format.release());
    await formatting.dispose();
  }
  await outline.waitFor({ state: "hidden" });
  const reopen = page.getByText(
    "本文が更新されました。ファイル構造を開き直してください。",
    {
      exact: true,
    },
  );
  await reopen.waitFor();
  const message = await reopen.boundingBox();
  const save = await button("保存").boundingBox();
  const frame = await page.locator(".gc-file-editor").boundingBox();
  assert.ok(message && save && message.y >= save.y + save.height);
  assert.ok(
    frame &&
      message.x >= frame.x &&
      message.x + message.width <= frame.x + frame.width &&
      message.y + message.height <= frame.y + frame.height,
  );
  if (process.env.GROVE_OUTLINE_SCREENSHOT)
    await page.screenshot({ path: process.env.GROVE_OUTLINE_SCREENSHOT });
  await button("ファイル構造").click();
  await amountDue.click();
  await page
    .locator(".gc-host .active-line-number")
    .filter({ hasText: /^3$/ })
    .waitFor();
  await button("保存").click();
  await page.locator(".gc-bar").filter({ hasText: "保存済み" }).waitFor();
  await open("sample.png");
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLImageElement>(".image-preview img")
        ?.naturalWidth === 1,
  );
  await page.getByTestId("run-tasks").click();
  await page
    .locator(".run-tasks button")
    .filter({ hasText: "pnpm run check" })
    .click();
  await button("実行する").click();
  await page
    .locator(".stream .output")
    .filter({ hasText: "42" })
    .first()
    .waitFor();
  await page.getByTestId("state").filter({ hasText: "完了" }).waitFor();
  await open("hello.ts");
  const line = page.locator(".gc-host .view-line").first();
  await line.waitFor();
  write("hello.ts", "// changed outside Grove\n");
  await page.getByTitle("変更を再読み込み", { exact: true }).click();
  await line.filter({ hasText: "changed outside Grove" }).waitFor();
  write("hello.ts", "// changed again\n");
  await open("hello.ts");
  await line.filter({ hasText: "changed again" }).waitFor();
  await line.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" // recovery-token");
  await page.locator(".gc-bar").filter({ hasText: "下書きあり" }).waitFor();
  await page.evaluate(() => sessionStorage.setItem("failRecoveryOnce", "yes"));
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("failRecoveryOnce")) return;
    const readDraft = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (key) {
      if (this.name === "buffers") {
        IDBObjectStore.prototype.get = readDraft;
        sessionStorage.removeItem("failRecoveryOnce");
        throw new DOMException("Recovery interrupted", "AbortError");
      }
      return readDraft.call(this, key);
    };
  });
  page.once("dialog", (dialog) => dialog.accept());
  await page.reload();
  await page
    .getByRole("alert")
    .filter({ hasText: "Recovery interrupted" })
    .waitFor();
  await line.click();
  await page.keyboard.type("must-not-replace");
  assert.doesNotMatch(await line.innerText(), /must-not-replace/);
  await page.locator(".gc-bar").filter({ hasText: "読み取り専用" }).waitFor();
  await button("下書きを再確認").click();
  await button("下書きを復元").click();
  await line.filter({ hasText: "recovery-token" }).waitFor();
  write("hello.ts", "// external writer\n");
  await page.getByTitle("変更を再読み込み", { exact: true }).click();
  await line.filter({ hasText: "recovery-token" }).waitFor();
  await button("保存").click();
  await page.locator(".gc-error").filter({ hasText: "外部" }).waitFor();
  assert.equal(
    readFileSync(join(cwd, "hello.ts"), "utf8"),
    "// external writer\n",
  );
  page.once("dialog", (dialog) => dialog.accept());
  await page.reload();
  await page.locator(".recovery").filter({ hasText: "ディスク" }).waitFor();
  assert.equal(await button("下書きを復元").count(), 0);
  assert.match(
    await page.locator(".recovery textarea").inputValue(),
    /recovery-token/,
  );
  page.once("dialog", (dialog) => dialog.accept());
  await button("下書きを破棄").click();
  await page.locator(".recovery").waitFor({ state: "hidden" });
  logger.info(
    "OK: Markdownの無害化、SQL・YAML・TOML・XML・JSON・TypeScript・Java・PNGの処理、pnpm、復旧、外部編集との競合",
  );
}

export async function parallel(page: Page, service: Service, repo: string) {
  const el = (id: string) => page.getByTestId(id);
  const state = (label: string) =>
    el("state").filter({ hasText: label }).waitFor();
  const send = async (text: string) => {
    await el("prompt").fill(text);
    await el("prompt").press("Control+Enter");
  };
  await page.setViewportSize({ width: 1020, height: 660 });
  await page.keyboard.press("Control+Alt+n");
  await el("repo").fill(repo);
  await page.locator("#sessionName").fill("並列実行");
  await el("create").click();
  await state("準備完了");
  await send("approval");
  await state("入力待ち");
  await page.locator(".ask").filter({ hasText: "npm test" }).waitFor();
  await page.keyboard.press("Control+Tab");
  await state("完了");
  await send("interrupt");
  await page
    .locator(".stream article")
    .filter({ hasText: "interrupt" })
    .waitFor();
  await state("実行中");
  assert.deepEqual(
    service.api
      .list()
      .map((s) => s.state)
      .sort(),
    ["running", "waiting"],
  );
  await page.keyboard.press("Control+Shift+Tab");
  await state("入力待ち");
  const waitingSession = service.api
    .list()
    .find((session) => session.state === "waiting");
  assert(waitingSession);
  const mainFile = join(waitingSession.cwd, "main.ts");
  const initialMain = readFileSync(mainFile);
  writeFileSync(mainFile, "// staged while waiting for approval\n");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: waitingSession.cwd });
  git("add", "--", "main.ts");
  writeFileSync(mainFile, initialMain);
  const refreshChanges = page.getByTitle("変更を再読み込み", { exact: true });
  const stagedWarning = page
    .locator(".work output")
    .filter({ hasText: /^ステージ済みの内容が作業ツリーと異なります。/ });
  await refreshChanges.click();
  await stagedWarning.waitFor();
  assert.equal(
    git("show", ":main.ts").toString(),
    "// staged while waiting for approval\n",
  );
  await state("入力待ち");
  if (process.env.GROVE_ACTIVE_REFRESH_SCREENSHOT)
    await page.screenshot({
      path: process.env.GROVE_ACTIVE_REFRESH_SCREENSHOT,
    });
  git("restore", "--staged", "--", "main.ts");
  await refreshChanges.click();
  await stagedWarning.waitFor({ state: "hidden" });
  const currentRequest = () => service.api.detail(waitingSession.id).asks[0];
  const changeLanguage = async (language: "ja" | "en") => {
    await page.keyboard.press("Control+Alt+k");
    await page
      .getByLabel("言語 / Language", { exact: true })
      .selectOption(language);
    await state(language === "en" ? "Waiting" : "入力待ち");
    assert.equal(await page.locator("html").getAttribute("lang"), language);
  };
  const approval = currentRequest();
  assert.equal(approval.kind, "approval");
  await el("prompt").fill("承認待ちの次の依頼");
  await changeLanguage("en");
  await page.getByRole("button", { name: "Decline", exact: true }).waitFor();
  assert.equal(await el("prompt").inputValue(), "承認待ちの次の依頼");
  assert.deepEqual(currentRequest(), approval);
  assert(
    !service.api
      .detail(waitingSession.id)
      .events.some((event) => event.kind === "decision"),
  );
  await page.locator(".sessions .selected").focus();
  await page.keyboard.press("F6");
  if (await page.evaluate(() => !!document.activeElement?.closest(".tree")))
    await page.keyboard.press("F6");
  assert(
    await page
      .getByRole("button", { name: "Decline", exact: true })
      .evaluate((button) => button === document.activeElement),
  );
  await page.keyboard.press("Enter");
  const englishReply = page.getByRole("textbox", {
    name: "Reply",
    exact: true,
  });
  await englishReply.fill("日本語の回答案");
  const firstQuestion = currentRequest();
  assert.equal(firstQuestion.kind, "input");
  await changeLanguage("ja");
  assert.deepEqual(currentRequest(), firstQuestion);
  assert.deepEqual(
    service.api
      .detail(waitingSession.id)
      .events.filter((event) => event.kind === "decision")
      .map((event) => event.text),
    ["#" + approval.approvalSeq + " decline"],
  );
  for (const [q, a] of [
    ["A?", "one"],
    ["B?", "two"],
  ]) {
    await page.locator(".ask").filter({ hasText: q }).waitFor();
    const reply = page.getByRole("textbox", { name: "回答" });
    assert.equal(await reply.inputValue(), q === "A?" ? "日本語の回答案" : "");
    await reply.fill(a);
    await reply.press("Enter");
  }
  await state("完了");
  await page.keyboard.press("Control+Tab");
  await state("実行中");
  await page.locator(".stop").click();
  await state("中断");
  await send("disconnect");
  await state("失敗");
  await page.locator(".stream article.error").last().waitFor();
  await send("interrupt");
  await state("実行中");
  await page.locator(".stop").click();
  await state("中断");
  assert.equal(service.tasks.size, 0);
  assert.equal(new Set(service.api.list().map((s) => s.cwd)).size, 2);
  await page.locator(".sessions .selected").focus();
  await page.keyboard.press("F6");
  assert(
    await page.evaluate(
      () => !!document.activeElement?.closest(".tree,.activity"),
    ),
  );
  logger.info(
    "OK: 1020×660の画面で2セッションを並行実行し、承認中の日英切り替え、回答の下書き復元、承認の拒否、質問への回答、中断、切断、再試行、F6での移動を確認",
  );
}
