import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scriptPath = "main.sh";
const cleanPath = "clean.sh";
const saved = "#!/bin/bash\nprintf 'ready\\n'\n";
const draft = '\tprintf "😺%s" $1\n';

test("未保存のシェルスクリプトを検査し、タブと絵文字の後ろの指摘へ移動する", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-shellcheck-browser-"));
  const repository = join(scratch, "repo");
  const tools = join(scratch, "bin");
  const executable = join(tools, "shellcheck");
  const originalPath = process.env.PATH ?? "";
  const originalOptions = process.env.SHELLCHECK_OPTS;
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  try {
    await mkdir(repository);
    await mkdir(tools);
    const realShellCheck = process.env.GROVE_TEST_SHELLCHECK;
    if (realShellCheck) {
      assert(isAbsolute(realShellCheck));
      await access(realShellCheck, constants.X_OK);
      await symlink(realShellCheck, executable);
    } else
      await writeFile(
        executable,
        `#!${process.execPath}
const { readFileSync } = require("node:fs");
const diagnostics = readFileSync(0, "utf8").includes(${JSON.stringify(draft)})
  ? [{ file: "-", line: 3, endLine: 3, column: 15, endColumn: 17, level: "info", code: 2086, message: "Double quote to prevent globbing and word splitting." }]
  : [];
console.log(JSON.stringify({ comments: diagnostics }));
process.exitCode = diagnostics.length ? 1 : 0;
`,
        { mode: 0o700 },
      );
    process.env.PATH = [tools, originalPath].join(delimiter);
    process.env.SHELLCHECK_OPTS = "--external-sources --exclude=SC2086";
    await writeFile(join(repository, scriptPath), saved);
    await writeFile(join(repository, cleanPath), saved);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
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
      for (const locale of ["ja", "en"]) {
        const ja = locale === "ja";
        const session = await service.api.create(repository, `Shell ${locale}`);
        if (ja && realShellCheck) {
          const sourceFile = join(scratch, "library.sh");
          await writeFile(sourceFile, "ROOT_VALUE=provided\n");
          const buffer =
            '#!/bin/bash\nsource "' +
            sourceFile +
            '"\nprintf "%s" "$ROOT_VALUE"\n';
          const result = await service.api.checkShell(
            session.id,
            scriptPath,
            randomUUID(),
            buffer,
          );
          assert.equal(result.kind, "checked");
          assert(result.diagnostics.some(({ code }) => code === 1091));
        }
        const page = await browser.newPage({
          viewport: ja
            ? { width: 1400, height: 800 }
            : { width: 1020, height: 660 },
        });
        let pausedReply: ReturnType<typeof deferred<void>> | undefined;
        try {
          page.setDefaultTimeout(8_000);
          const pageErrors: string[] = [];
          page.on("pageerror", (error) => pageErrors.push(error.message));
          await page.exposeFunction(
            "invoke",
            async (operation: string, ...args: unknown[]) => {
              const gate = operation === "checkShell" ? pausedReply : undefined;
              const result: unknown = await dispatchDesktopRequest(
                handlers,
                operation,
                args,
              );
              await gate?.promise;
              return result;
            },
          );
          await page.addInitScript(
            ({ sessionId, scriptPath, locale }) => {
              localStorage.setItem("grove.locale", locale);
              localStorage.setItem("current", JSON.stringify(sessionId));
              localStorage.setItem("editing", "true");
              localStorage.setItem("selected", JSON.stringify(scriptPath));
              Reflect.set(window, "grove", {
                invoke: async (operation: string, ...args: unknown[]) => {
                  const invoke: unknown = Reflect.get(window, "invoke");
                  if (typeof invoke !== "function") throw new Error("invoke");
                  const result: unknown = await invoke(operation, ...args);
                  if (operation === "checkShell") {
                    const html = document.documentElement;
                    html.dataset.shellCheckReplies = String(
                      Number(html.dataset.shellCheckReplies ?? "0") + 1,
                    );
                  }
                  return result;
                },
                on: () => () => {},
              });
            },
            { sessionId: session.id, scriptPath, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          const editor = page.locator('.gc-file-host[aria-busy="false"]');
          await editor.locator(".view-line").first().click();
          await page.keyboard.press("Control+End");
          await page.keyboard.insertText(draft);
          const action = page.getByRole("button", {
            name: ja ? "ShellCheck で検査" : "Check with ShellCheck",
            exact: true,
          });
          const actions = page.getByRole("button", {
            name: ja ? "このファイルの操作" : "Actions for this file",
            exact: true,
          });
          await actions.click();
          const search = page.getByRole("searchbox", {
            name: ja ? "ファイルの操作を検索" : "Search file actions",
          });
          await search.fill("Prettier");
          await action.waitFor({ state: "hidden" });
          await search.fill(ja ? "Check with ShellCheck" : "ShellCheck で検査");
          await action.waitFor();
          const screenshot = process.env.GROVE_SHELLCHECK_SCREENSHOTS;
          if (screenshot)
            await page.screenshot({
              path: `${screenshot}-search-${locale}.png`,
            });
          await action.focus();
          await page.keyboard.press("Enter");
          const problems = page.getByRole("region", {
            name: ja ? "問題" : "Problems",
            exact: true,
          });
          const issue = problems.getByRole("button", { name: /3:16.*SC2086/ });
          await issue.waitFor();
          await actions.click();
          if (screenshot)
            await page.screenshot({ path: `${screenshot}-${locale}.png` });
          await issue.focus();
          await page.keyboard.press("Enter");
          await page.keyboard.insertText("HERE");
          await editor
            .locator(".view-line")
            .filter({ hasText: '😺%s" HERE$1' })
            .waitFor();
          await issue.waitFor({ state: "hidden" });

          const waiting = problems.getByText(
            ja ? "ShellCheck で検査中…" : "Checking with ShellCheck…",
            { exact: true },
          );
          async function releaseReply(replies: number) {
            pausedReply?.resolve();
            pausedReply = undefined;
            await page
              .locator('html[data-shell-check-replies="' + replies + '"]')
              .waitFor({ state: "attached" });
            await page.evaluate(
              () =>
                new Promise<void>((resolve) =>
                  requestAnimationFrame(() =>
                    requestAnimationFrame(() => resolve()),
                  ),
                ),
            );
          }

          await page.keyboard.press("Control+z");
          pausedReply = deferred<void>();
          await action.click();
          await waiting.waitFor();
          await editor.locator(".view-line").last().click();
          await page.keyboard.insertText("# changed");
          await problems
            .getByText(
              ja
                ? /検査中に本文が変わりました/
                : /The buffer changed during inspection/,
            )
            .waitFor();
          await releaseReply(2);
          assert.equal(await issue.count(), 0);

          await page.keyboard.press("Control+z");
          pausedReply = deferred<void>();
          await action.click();
          await waiting.waitFor();
          const files = page.getByRole("button", {
            name: ja ? "ファイル" : "Files",
            exact: true,
          });
          await files.click();
          page.once("dialog", (dialog) => dialog.accept());
          await page.getByTitle(cleanPath, { exact: true }).click();
          await problems.waitFor({ state: "hidden" });
          await releaseReply(3);
          await action.click();
          await problems
            .getByText(
              ja ? "ShellCheck の指摘はありません。" : "No ShellCheck issues.",
            )
            .waitFor();
          assert.equal(await issue.count(), 0);
          assert.deepEqual(pageErrors, []);
          for (const path of [scriptPath, cleanPath]) {
            assert.equal(
              await readFile(join(session.cwd, path), "utf8"),
              saved,
            );
          }
        } finally {
          pausedReply?.resolve();
          await page.close();
        }
      }
    } finally {
      await browser.close();
    }
  } finally {
    process.env.PATH = originalPath;
    if (originalOptions === undefined) delete process.env.SHELLCHECK_OPTS;
    else process.env.SHELLCHECK_OPTS = originalOptions;
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
