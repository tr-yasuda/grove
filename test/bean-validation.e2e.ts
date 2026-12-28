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
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const compilerAvailable = jdkCompilerAvailable();
const compilerRequired = "JDK 17 以降の jdk.compiler が必要です。";
const file = "Invoice.java";
const source = [
  "import jakarta.validation.constraints.Size;",
  "",
  "class Invoice {",
  "  String description;",
  "}",
  "",
].join("\r\n");

test(
  "未保存の Bean Validation 制約を検査し、問題を選んで注釈の先頭へ移動する",
  {
    skip:
      !compilerAvailable && process.env.GITHUB_ACTIONS !== "true"
        ? compilerRequired
        : false,
    timeout: 65_000,
  },
  async () => {
    assert(compilerAvailable, compilerRequired);
    const scratch = await mkdtemp(join(tmpdir(), "grove-bean-validation-"));
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "profile.sqlite"), () => {});
    try {
      const browser = await launchChromium();
      try {
        const repo = join(scratch, "repo");
        await mkdir(repo);
        await writeFile(join(repo, file), source);
        const git = (...args: string[]) =>
          execFileSync("git", args, { cwd: repo });
        git("init", "-q");
        git("add", ".");
        git(...testGitIdentity, "commit", "-qm", "Initial");
        const session = await service.api.create(repo, "Bean Validation");
        const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
          ...service.api,
          choose: async () => undefined,
          flushDraftStorage: () => {},
          reloadRenderer: async () => {},
          setDialogLanguage: () => {},
          pluginCatalog: async () => "",
          terminal: async () => {},
          input: () => {},
          terminalDrained: () => {},
        };
        for (const locale of ["ja", "en"] as const) {
          const ja = locale === "ja";
          const page = await browser.newPage({
            viewport: { width: ja ? 1440 : 940, height: ja ? 800 : 640 },
          });
          page.setDefaultTimeout(8_000);
          const errors: string[] = [];
          page.on("pageerror", (error) => errors.push(error.message));
          let holdDiagnosis: ReturnType<typeof deferred<void>> | undefined;
          await page.exposeFunction(
            "invoke",
            async (operation: string, ...args: unknown[]) => {
              const hold = operation === "diagnose" ? holdDiagnosis : undefined;
              const result = await dispatchDesktopRequest(
                handlers,
                operation,
                args,
              );
              if (hold) {
                await page.evaluate(() => {
                  document.documentElement.dataset.beanValidationReplyHeld =
                    "true";
                });
                await hold.promise;
              }
              return result;
            },
          );
          await page.addInitScript(
            ({ id, path, locale }) => {
              localStorage.setItem("grove.locale", locale);
              localStorage.setItem("current", JSON.stringify(id));
              localStorage.setItem("editing", "true");
              localStorage.setItem("selected", JSON.stringify(path));
              window.grove = {
                invoke: (operation, ...args) =>
                  window.invoke(operation, ...args),
                on: () => () => {},
              };
            },
            { id: session.id, path: file, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          const editor = page.locator('.gc-file-host[aria-busy="false"]');
          const lines = editor.locator(".view-line");
          await lines.filter({ hasText: "String description;" }).click();
          await page.keyboard.press("Home");
          await page.keyboard.insertText("/* 🧾 */ @Size(min = 5, max = 2) ");
          await lines.filter({ hasText: "🧾" }).waitFor();
          const check = page.getByRole("button", {
            name: ja ? "Bean Validation 検査" : "Check Bean Validation",
            exact: true,
          });
          assert.equal(
            await check.innerText(),
            ja ? "Bean Validation 検査" : "Bean Validation",
          );
          await check.click();
          const problems = page.getByRole("region", {
            name: ja ? "問題" : "Problems",
            exact: true,
          });
          const finding = problems.getByRole("button", {
            name: ja
              ? /4:12.*@Size.*min.*max.*以下/
              : /4:12.*@Size.*min.*less than or equal to.*max/,
          });
          await finding.waitFor();
          const editorSize = await editor.boundingBox();
          assert(
            editorSize && editorSize.height >= 140,
            "問題を開いても本文を縦に140px以上表示する",
          );
          await finding.focus();
          await page.keyboard.press("Enter");
          const screenshot = process.env.GROVE_BEAN_VALIDATION_SCREENSHOTS;
          if (screenshot)
            await page.screenshot({ path: `${screenshot}-${locale}.png` });
          await page.keyboard.insertText("/*selected*/");
          await lines.filter({ hasText: "/*selected*/@Size" }).waitFor();
          await finding.waitFor({ state: "detached" });

          holdDiagnosis = deferred<void>();
          try {
            await check.click();
            await problems
              .getByText(ja ? "検査中…" : "Checking…", { exact: true })
              .waitFor();
            await page.waitForFunction(
              () =>
                document.documentElement.dataset.beanValidationReplyHeld ===
                "true",
            );
            await lines.filter({ hasText: "/*selected*/@Size" }).click();
            await page.keyboard.press("Home");
            await page.keyboard.press("Shift+End");
            await page.keyboard.insertText(
              "@Size(min = 2, max = 2) String description;",
            );
            await lines.filter({ hasText: "min = 2, max = 2" }).waitFor();
          } finally {
            holdDiagnosis.resolve();
            holdDiagnosis = undefined;
          }
          await problems
            .getByText(
              ja
                ? /検査中に内容が変わりました/
                : /file changed during inspection/,
            )
            .waitFor();
          assert.equal(await finding.count(), 0);
          await check.click();
          await problems
            .getByText(
              ja
                ? /親型を明示していない型/
                : /types without explicit supertypes/,
            )
            .waitFor();
          assert.match(
            await problems.innerText(),
            ja ? /現在の診断結果はありません/ : /No diagnostics/,
          );
          assert.equal(await problems.getByRole("button").count(), 0);
          assert.equal(await readFile(join(session.cwd, file), "utf8"), source);
          assert.deepEqual(errors, []);
          await page.close();
        }
      } finally {
        await browser.close();
      }
    } finally {
      await service.shutdown();
      service.store.db.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
