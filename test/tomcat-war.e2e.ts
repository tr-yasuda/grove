import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { createTestWar, testTomcatHome } from "./fixtures/tomcatWar.ts";

test(
  "Tomcat の起動を確認してから WAR をデプロイし、HTTP 応答とログを調べて停止する",
  {
    skip:
      !testTomcatHome &&
      "GROVE_TEST_TOMCAT_HOME に試験専用 Tomcat 10.1 が必要です。",
  },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-tomcat-browser-"));
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    try {
      const repository = join(scratch, "repo");
      await mkdir(repository);
      await createTestWar(scratch, repository);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "base");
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
      const browser = await launchChromium();
      try {
        const errors: string[] = [];
        const screenshots = process.env.GROVE_TOMCAT_SCREENSHOTS;
        for (const locale of ["ja", "en"] as const) {
          const text = (ja: string, en: string) => (locale === "ja" ? ja : en);
          const session = await service.api.create(repository, "Tomcat");
          const page = await browser.newPage({
            viewport: { width: locale === "ja" ? 1320 : 760, height: 800 },
          });
          page.setDefaultTimeout(12_000);
          page.on("pageerror", (error) => errors.push(error.message));
          await page.exposeFunction(
            "invoke",
            (method: string, ...args: unknown[]) =>
              dispatchDesktopRequest(handlers, method, args),
          );
          await page.addInitScript(
            ({ id, locale }) => {
              localStorage.setItem("current", JSON.stringify(id));
              localStorage.setItem("grove.locale", locale);
              window.grove = { invoke: window.invoke, on: () => () => {} };
            },
            { id: session.id, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          const title = text("Tomcat で WAR を確認", "Check WAR in Tomcat");
          const button = page.getByRole("button", { name: title });
          await button.press("Enter");
          const dialog = page.getByRole("dialog", { name: title });
          const war = dialog.getByRole("textbox", {
            name: text("作業ツリー内の WAR", "WAR in worktree"),
          });
          assert(
            await war.evaluate((field) => field === document.activeElement),
          );
          await war.fill("sample.war");
          await dialog
            .getByRole("textbox", {
              name: text("Tomcat の配置先", "Tomcat installation"),
            })
            .fill(testTomcatHome!);
          await dialog
            .getByRole("button", {
              name: text("起動内容を確認", "Review launch"),
            })
            .click();
          await dialog.getByText(session.cwd, { exact: true }).waitFor();
          await dialog
            .getByText(/10\.1\.\d+/)
            .first()
            .waitFor();
          assert.equal(service.api.tomcatWarStatus(session.id), undefined);
          if (screenshots)
            await page.screenshot({
              path: `${screenshots}-${locale}-approval.png`,
            });
          await dialog
            .getByRole("button", {
              name: text("起動する", "Start Tomcat"),
            })
            .click();
          const deployed = dialog.getByText(text("デプロイ済み", "Deployed"), {
            exact: true,
          });
          const stopped = dialog.getByText(text("停止しました", "Stopped"), {
            exact: true,
          });
          await deployed
            .or(dialog.getByRole("alert"))
            .or(stopped)
            .first()
            .waitFor({ timeout: 55_000 });
          assert(await deployed.isVisible(), await dialog.innerText());
          const url = await dialog
            .getByRole("textbox", {
              name: text("接続先 URL", "Endpoint URL"),
            })
            .inputValue();
          assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
          assert.equal(
            service.api.tomcatWarStatus(session.id)?.http,
            undefined,
          );
          await dialog
            .getByRole("button", {
              name: text("HTTP 応答を確認", "Check HTTP response"),
            })
            .click();
          await dialog.getByText("HTTP 200", { exact: true }).waitFor();
          await dialog
            .getByText(text("Tomcat のログ", "Tomcat log"), { exact: true })
            .click();
          const logOutput = dialog.getByRole("textbox", {
            name: text("ログの内容", "Log output"),
          });
          assert.match(
            await logOutput.inputValue(),
            /Starting ProtocolHandler/,
          );
          if (screenshots)
            await page.screenshot({
              path: `${screenshots}-${locale}-deployed.png`,
            });
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          await button.press("Enter");
          await dialog.getByText("HTTP 200", { exact: true }).waitFor();
          assert.equal(
            await dialog
              .getByRole("textbox", {
                name: text("接続先 URL", "Endpoint URL"),
              })
              .inputValue(),
            url,
          );
          await dialog
            .getByRole("button", { name: text("停止する", "Stop Tomcat") })
            .click();
          await dialog
            .getByText(text("停止しました", "Stopped"), { exact: true })
            .waitFor();
          await assert.rejects(fetch(url));
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          assert(
            await button.evaluate(
              (control) => control === document.activeElement,
            ),
          );
          await page.close();
        }
        assert.deepEqual(errors, []);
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
