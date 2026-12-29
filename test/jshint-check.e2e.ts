import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { deferred } from "./deferred.ts";
import { launchChromium } from "./chromium.ts";
import {
  installJshintFixture,
  jshintConfig,
  jshintDraft,
  jshintPath,
  jshintSaved,
} from "./fixtures/editorJshint.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const projectPath = "packages/site";
const filePath = `${projectPath}/${jshintPath}`;
const configPath = `${projectPath}/.jshintrc`;

test("未保存の JavaScript を承認した JSHint で検査し、指摘位置へ移動する", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-jshint-browser-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repo = join(scratch, "repo");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  try {
    await mkdir(join(repo, dirname(filePath)), { recursive: true });
    await writeFile(join(repo, filePath), jshintSaved);
    await writeFile(join(repo, configPath), jshintConfig);
    await writeFile(join(repo, ".gitignore"), "node_modules/\n");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "JavaScript");
    const browser = await launchChromium();
    try {
      for (const locale of ["ja", "en"]) {
        const ja = locale === "ja";
        const session = await service.api.create(repo, `JavaScript ${locale}`);
        const executable = await installJshintFixture(
          join(session.cwd, projectPath),
        );
        const page = await browser.newPage({
          viewport: ja
            ? { width: 1460, height: 820 }
            : { width: 1010, height: 670 },
        });
        page.setDefaultTimeout(8_000);
        let runs = 0;
        let hold: ReturnType<typeof deferred<void>> | undefined;
        const handlers = {
          ...service.api,
          choose: async () => undefined,
          pluginCatalog: async () => "",
          reloadRenderer: async () => {},
          flushDraftStorage: () => {},
          setDialogLanguage: () => {},
          terminal: () => {
            throw Error("この試験では端末を使いません。");
          },
          terminalDrained: () => {},
          input: () => {},
        } satisfies Parameters<typeof dispatchDesktopRequest>[0];
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.exposeFunction(
          "invoke",
          async (operation: string, ...args: unknown[]) => {
            if (operation !== "runJshint")
              return dispatchDesktopRequest(handlers, operation, args);
            runs++;
            const release = hold;
            const result: unknown = await dispatchDesktopRequest(
              handlers,
              operation,
              args,
            );
            await release?.promise;
            return result;
          },
        );
        await page.addInitScript(
          ({ id, filePath, locale }) => {
            localStorage.setItem("grove.locale", locale);
            localStorage.setItem("current", JSON.stringify(id));
            localStorage.setItem("editing", "true");
            localStorage.setItem("selected", JSON.stringify(filePath));
            Reflect.set(window, "grove", {
              invoke: async (operation: string, ...args: unknown[]) => {
                const invoke: unknown = Reflect.get(window, "invoke");
                if (typeof invoke !== "function") throw Error("IPC");
                const result: unknown = await invoke(operation, ...args);
                if (operation === "runJshint") {
                  const root = document.documentElement;
                  root.dataset.jshintReplies = String(
                    Number(root.dataset.jshintReplies ?? 0) + 1,
                  );
                }
                return result;
              },
              on: () => () => {},
            });
          },
          { id: session.id, filePath, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const editor = page.locator('.gc-file-host[aria-busy="false"]');
        await editor.locator(".view-line").first().click();
        await page.keyboard.press("Control+End");
        await page.keyboard.insertText(jshintDraft);
        const action = page.getByRole("button", {
          name: ja ? "JSHint で検査" : "Check with JSHint",
          exact: true,
        });
        await action.press("Enter");
        const approvalLabel = ja ? "JSHint を実行" : "Run JSHint";
        const approval = page.getByRole("dialog", { name: approvalLabel });
        const approve = approval.getByRole("button", { name: approvalLabel });
        for (const target of [
          filePath,
          session.cwd,
          join(session.cwd, projectPath),
          join(session.cwd, configPath),
          executable,
        ])
          await approval.getByText(target, { exact: true }).waitFor();
        assert.equal(runs, 0);
        const screenshot = process.env.GROVE_JSHINT_SCREENSHOTS;
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-approval.png`,
          });
        const cancel = approval.getByRole("button", {
          name: ja ? "キャンセル" : "Cancel",
          exact: true,
        });
        assert.equal(
          await cancel.evaluate((button) => button === document.activeElement),
          true,
        );
        await page.keyboard.press("Escape");
        await approval.waitFor({ state: "hidden" });
        assert.equal(
          await action.evaluate((button) => button === document.activeElement),
          true,
        );
        assert.equal(runs, 0);
        await action.press("Enter");
        await approve.press("Enter");
        const issues = page
          .getByRole("region", { name: ja ? "問題" : "Problems", exact: true })
          .getByRole("region", { name: "JSHint", exact: true });
        const finding = issues.getByRole("button", {
          name: /2:1.*W117.*'missing' is not defined/,
        });
        await finding.waitFor();
        assert.equal(runs, 1);
        assert.equal(
          await readFile(join(session.cwd, filePath), "utf8"),
          jshintSaved,
        );
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-problems.png`,
          });
        await finding.press("Enter");
        await page.keyboard.insertText("/* here */ ");
        await editor
          .locator(".view-line")
          .filter({ hasText: "/* here */ missing();" })
          .waitFor();
        await issues.waitFor({ state: "hidden" });

        const changedConfig = join(session.cwd, configPath);
        await action.press("Enter");
        await approve.waitFor();
        await writeFile(changedConfig, '{"undef":false}');
        await approve.press("Enter");
        await issues
          .getByRole("alert")
          .getByText(ja ? /照合できませんでした/ : /Could not verify/)
          .waitFor();
        await writeFile(changedConfig, jshintConfig);

        hold = deferred<void>();
        try {
          await action.press("Enter");
          await approve.press("Enter");
          await issues
            .getByText(ja ? "検査中…" : "Checking…", { exact: true })
            .waitFor();
          await editor.locator(".view-line").last().click();
          await page.keyboard.press("End");
          await page.keyboard.insertText(" /* later edit */");
          await issues.waitFor({ state: "hidden" });
        } finally {
          hold.resolve();
          hold = undefined;
        }
        await page
          .locator('html[data-jshint-replies="3"]')
          .waitFor({ state: "attached" });
        await issues.waitFor({ state: "hidden" });

        await editor.locator(".view-line").last().click();
        await page.keyboard.press("Home");
        await page.keyboard.insertText("\t");
        await action.press("Enter");
        await approve.press("Enter");
        const lineFinding = issues.getByRole("button", { name: /\b2\s+W117/ });
        await lineFinding.waitFor();
        if (screenshot)
          await page.screenshot({ path: `${screenshot}-${locale}-line.png` });
        await lineFinding.press("Enter");
        await page.keyboard.insertText("/* line start */");
        await editor
          .locator(".view-line")
          .filter({ hasText: /^\/\*\sline\sstart\s\*\// })
          .waitFor();
        await issues.waitFor({ state: "hidden" });

        const ignore = join(session.cwd, projectPath, ".jshintignore");
        await writeFile(ignore, jshintPath + "\n");
        await action.press("Enter");
        await approval.getByText(ignore, { exact: true }).waitFor();
        await approve.press("Enter");
        await issues
          .getByText(
            ja
              ? "このファイルは JSHint の無視設定に該当します。"
              : "JSHint ignored this file.",
            { exact: true },
          )
          .waitFor();
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-ignored.png`,
          });
        assert.equal(runs, 5);
        await rm(ignore);
        await writeFile(changedConfig, '{"prereq":[]}');
        await action.press("Enter");
        await approve.press("Enter");
        await issues
          .getByRole("alert")
          .getByText(
            ja
              ? /prereq に対応していません/
              : /does not support the prereq option/,
          )
          .waitFor();
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-unsupported.png`,
          });

        await writeFile(changedConfig, jshintConfig);
        const linkedIgnore = join(scratch, "linked-ignore");
        await writeFile(linkedIgnore, jshintPath + "\n");
        await symlink(linkedIgnore, ignore);
        await action.press("Enter");
        await issues
          .getByRole("alert")
          .getByText(
            ja
              ? /\.jshintignore に作業ツリー内の通常ファイル/
              : /Use regular files in this worktree.*\.jshintignore/,
          )
          .waitFor();
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-unreadable.png`,
          });
        assert.equal(runs, 6);
        assert.equal(
          await readFile(join(session.cwd, filePath), "utf8"),
          jshintSaved,
        );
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
});
