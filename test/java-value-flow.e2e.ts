import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";
import { waitWithin } from "./fixtures/waitWithin.ts";

const hasJdk = jdkCompilerAvailable();
const path = "Price.java";
const source = [
  "class Price {",
  "  int price(int input) {",
  "    int amount = 42;",
  "    return amount;",
  "  }",
  "}",
  "",
].join("\r\n");

test(
  "未保存の変数の出どころと使用先を見つけ、同じ編集内容の根拠へ移動する",
  { skip: !hasJdk && process.env.GITHUB_ACTIONS !== "true", timeout: 65_000 },
  async ({ signal }) => {
    assert(hasJdk, "PATH 上で JDK 17 以降を利用できません。");
    const previous = process.env.ADE_WORKTREES;
    await using scratch = {
      path: await mkdtemp(join(tmpdir(), "grove-java-value-flow-")),
      async [Symbol.asyncDispose]() {
        if (previous === undefined) delete process.env.ADE_WORKTREES;
        else process.env.ADE_WORKTREES = previous;
        await rm(this.path, { recursive: true, force: true });
      },
    };
    process.env.ADE_WORKTREES = join(scratch.path, "trees");
    await using grove = {
      service: new Service(join(scratch.path, "profile.sqlite"), () => {}),
      async [Symbol.asyncDispose]() {
        try {
          await this.service.shutdown();
        } finally {
          this.service.store.db.close();
        }
      },
    };
    const { service } = grove;
    const repository = join(scratch.path, "repository");
    await mkdir(repository);
    await writeFile(join(repository, path), source);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.api.create(repository, "Java の値を調べる");
    await using browser = await launchChromium();
    const errors: string[] = [];
    for (const locale of ["ja", "en"] as const) {
      const label = (ja: string, en: string) => (locale === "ja" ? ja : en);
      const page = await browser.newPage({
        viewport: { width: 790, height: 740 },
      });
      page.setDefaultTimeout(10_000);
      page.on("pageerror", (error) => errors.push(error.message));
      const replyHeld = deferred<unknown>();
      const releaseReply = deferred<void>();
      const cancelled = deferred<unknown>();
      let holdNext = false;
      await page.exposeFunction(
        "invoke",
        async (operation: string, ...args: unknown[]) => {
          if (operation === "cancelJavaValueFlow") cancelled.resolve(args[0]);
          const held = operation === "javaValueFlow" && holdNext;
          if (held) holdNext = false;
          const reply = await dispatchDesktopRequest(
            {
              ...service.api,
              choose: async () => undefined,
              flushDraftStorage: () => {},
              reloadRenderer: async () => {},
              setDialogLanguage: () => {},
              pluginCatalog: async () => "",
              terminal: async () => {},
              input: () => {},
              terminalDrained: () => {},
            },
            operation,
            args,
          );
          if (held) {
            replyHeld.resolve(args[0]);
            await releaseReply.promise;
          }
          return reply;
        },
      );
      await page.addInitScript(
        ({ sessionId, path, locale }) => {
          localStorage.setItem("grove.locale", locale);
          localStorage.setItem("current", JSON.stringify(sessionId));
          localStorage.setItem("editing", "true");
          localStorage.setItem("selected", JSON.stringify(path));
          window.grove = {
            invoke: async (operation, ...args) => {
              const reply = await window.invoke(operation, ...args);
              if (
                operation === "javaValueFlow" &&
                typeof args[0] === "string"
              ) {
                document.documentElement.dataset.valueFlowReply = args[0];
              }
              return reply;
            },
            on: () => () => {},
          };
        },
        { sessionId: session.id, path, locale },
      );
      await page.goto(new URL("../dist/index.html", import.meta.url).href);
      const lines = page.locator('.gc-file-host[aria-busy="false"] .view-line');
      await lines.filter({ hasText: "int amount = 42;" }).click();
      await page.keyboard.press("Home");
      await page.keyboard.press("Home");
      await page.keyboard.press("Shift+End");
      await page.keyboard.insertText("    int amount = input;");
      await page.keyboard.press("Home");
      await page.keyboard.press("Home");
      for (let column = 0; column < 9; column++)
        await page.keyboard.press("ArrowRight");

      const action = label("Java の値をたどる", "Trace Java value");
      const operations = page.getByRole("button", {
        name: label("このファイルの操作", "Actions for this file"),
        exact: true,
      });
      await operations.click();
      await page.getByRole("button", { name: action, exact: true }).click();
      const panel = page.getByRole("region", { name: action });
      const origins = panel.getByRole("group", {
        name: label("出どころ", "Origins"),
      });
      const uses = panel.getByRole("group", { name: label("使用先", "Uses") });
      await origins.getByRole("button", { name: /2:\d+.*input/ }).waitFor();
      const returned = uses.getByRole("button", {
        name: /4:\d+.*return amount/,
      });
      await returned.waitFor();
      const scopeNote = panel.getByText(
        label(
          "同じメソッド内の候補です。",
          "Possible paths within this method.",
        ),
        { exact: false },
      );
      assert.equal(await scopeNote.isVisible(), true);
      const screenshots = process.env.GROVE_JAVA_VALUE_FLOW_SCREENSHOTS;
      if (screenshots)
        await page.screenshot({ path: join(screenshots, `${locale}.png`) });
      await returned.click();
      const codeEditor = page.locator(".gc-file-host");
      assert.equal(
        await codeEditor.evaluate((element) =>
          element.contains(document.activeElement),
        ),
        true,
      );
      await page.keyboard.insertText("return amount + 1;");
      await lines
        .filter({ hasText: /^\s*return\s+amount\s+\+\s+1;$/u })
        .waitFor();
      await panel
        .getByText(
          label(
            "本文が変わりました。調べ直してください。",
            "The file changed. Trace again.",
          ),
        )
        .waitFor();
      assert.equal(await returned.count(), 0);
      if (locale === "en") {
        const edit = lines.filter({ hasText: "int amount = input;" });
        await edit.click();
        await page.keyboard.press("Home");
        await page.keyboard.press("Home");
        for (let column = 0; column < 9; column++)
          await page.keyboard.press("ArrowRight");
        holdNext = true;
        const refresh = panel.getByRole("button", { name: "Trace again" });
        let requestId: unknown;
        try {
          await refresh.click();
          requestId = await waitWithin(
            replyHeld.promise,
            10_000,
            "Java の再解析結果を受け取れませんでした。",
            signal,
          );
          assert.equal(typeof requestId, "string");
          await edit.click();
          await page.keyboard.press("Home");
          await page.keyboard.press("Home");
          await page.keyboard.press("Shift+End");
          await page.keyboard.insertText("    int amount = input + 2;");
          await panel.getByText("The file changed. Trace again.").waitFor();
          assert.equal(
            await waitWithin(
              cancelled.promise,
              10_000,
              "本文を編集しても中止要求が届きませんでした。",
              signal,
            ),
            requestId,
          );
        } finally {
          releaseReply.resolve();
        }
        await page.waitForFunction(
          (id) => document.documentElement.dataset.valueFlowReply === id,
          requestId,
        );
        await page.evaluate(
          () =>
            new Promise<void>((resolve) => {
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              );
            }),
        );
        assert.equal(
          await panel.getByText("The file changed. Trace again.").isVisible(),
          true,
        );
        assert.equal(await origins.count(), 0);
        await page.keyboard.press("Home");
        await page.keyboard.press("Home");
        for (let column = 0; column < 9; column++)
          await page.keyboard.press("ArrowRight");
        await refresh.click();
        await origins
          .getByRole("button", { name: /Literal.*3:\d+.*2/ })
          .waitFor();
      }
      assert.equal(await service.api.read(session.id, path), source);
      await page.close();
    }
    assert.deepEqual(errors, []);
  },
);
