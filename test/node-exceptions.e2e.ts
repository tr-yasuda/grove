import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const reportSource = [
  'import { readFileSync } from "node:fs";',
  "export function readReport() {",
  '  const reportPath = "missing-report.json";',
  "  try {",
  '    return readFileSync(reportPath, "utf8");',
  "  } catch {",
  '    return "fallback report";',
  "  }",
  "}",
].join("\n");

const rejectionSource = [
  'process.on("unhandledRejection", () => console.log("rejection listener ran"));',
  "function readLater() {",
  '  Promise.reject("report unavailable");',
  "}",
  "readLater();",
].join("\n");

test(
  "例外の設定を確認し、版が一致する利用者フレームと Promise の拒否を日本語と英語で調べられる",
  { timeout: 80_000 },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-node-exceptions-"));
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "profile.sqlite"), () => {});
    const browser = await launchChromium();
    try {
      const repo = join(scratch, "repo");
      await mkdir(repo);
      await writeFile(join(repo, "report.mjs"), reportSource);
      await writeFile(
        join(repo, "main.mjs"),
        'import { readReport } from "./report.mjs";\nconsole.log(readReport());\n',
      );
      await writeFile(join(repo, "main.cjs"), rejectionSource);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repo });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "base");

      for (const locale of ["ja", "en"] as const) {
        const ja = locale === "ja";
        const text = (japanese: string, english: string) =>
          ja ? japanese : english;
        const filename = ja ? "main.mjs" : "main.cjs";
        const session = await service.api.create(repo, "Node.js");
        const page = await browser.newPage({
          viewport: { width: ja ? 1440 : 900, height: 790 },
        });
        page.setDefaultTimeout(10_000);
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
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
        await page.exposeFunction(
          "invoke",
          (operation: string, ...args: unknown[]) =>
            dispatchDesktopRequest(handlers, operation, args),
        );
        await page.addInitScript(
          ({ sessionId, locale, filename }) => {
            localStorage.setItem("grove.locale", locale);
            localStorage.setItem("current", JSON.stringify(sessionId));
            localStorage.setItem("editing", "true");
            localStorage.setItem("selected", JSON.stringify(filename));
            window.grove = {
              invoke: Reflect.get(window, "invoke"),
              on: () => () => {},
            };
          },
          { sessionId: session.id, locale, filename },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const launch = text(
          "Node.js を実行またはデバッグ",
          "Run or debug Node.js",
        );
        await page.getByRole("button", { name: launch, exact: true }).click();
        const dialog = page.getByRole("dialog", { name: launch });
        const mode = dialog.getByLabel(text("モード", "Mode"));
        const exceptionMode = dialog.getByLabel(
          text("例外で停止", "Pause on exceptions"),
        );
        assert.equal(await exceptionMode.count(), 0);
        await mode.selectOption("debug");
        await dialog
          .getByLabel(text("停止点の行番号", "Breakpoint lines"))
          .fill("");
        assert.equal(await exceptionMode.inputValue(), "none");
        await exceptionMode.focus();
        await page.keyboard.press(ja ? "End" : "ArrowDown");
        assert.equal(await exceptionMode.inputValue(), ja ? "all" : "uncaught");
        const screenshot = process.env.GROVE_NODE_EXCEPTION_SCREENSHOTS;
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-settings.png`,
          });
        await dialog
          .getByRole("button", {
            name: text("実行内容を確認", "Review launch"),
          })
          .click();
        await dialog
          .getByText(text("すべての例外", "Uncaught exceptions only"), {
            exact: true,
          })
          .waitFor();
        assert.equal(service.api.nodeRunState(session.id), undefined);
        assert(
          await dialog
            .locator("form")
            .evaluate((form) => form.scrollWidth <= form.clientWidth + 1),
        );
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-confirm.png`,
          });
        await dialog
          .getByRole("button", { name: text("実行を開始", "Start Node.js") })
          .click();

        const panel = page.getByRole("region", {
          name: text("Node.js の実行", "Node.js run"),
        });
        const status = panel.getByRole("status");
        const resume = panel.getByRole("button", {
          name: text("再開", "Resume"),
          exact: true,
        });
        await status.getByText(text("一時停止中", "Paused")).waitFor();
        await resume.click();
        const reason = text("例外で停止", "Paused on a Promise rejection");
        await status.getByText(reason, { exact: true }).waitFor();
        const stack = panel.getByRole("region", {
          name: text("コールスタック", "Call stack"),
        });
        const ownFrame = stack.getByRole("button", {
          name: ja ? /^readReport.*report\.mjs:5$/ : /^readLater.*main\.cjs:3$/,
          pressed: true,
        });
        await ownFrame.waitFor();
        if (ja) {
          assert.match(
            await stack.getByRole("button").first().innerText(),
            /^readFileSync/,
          );
          await panel
            .getByRole("region", { name: "変数" })
            .getByText("reportPath", { exact: true })
            .waitFor();
        } else {
          assert.equal(
            await panel
              .getByText("report unavailable", { exact: true })
              .count(),
            0,
          );
        }
        await stack
          .getByRole("button", {
            name: text("選択位置を開く", "Open selected location"),
          })
          .click();
        await page.waitForFunction(
          (source) => {
            const editor = document.querySelector(".gc-file-host");
            const cursor = editor?.querySelector(".cursors-layer .cursor");
            const target = [
              ...(editor?.querySelectorAll(".view-line") ?? []),
            ].find((line) =>
              line.textContent?.replaceAll("\u00a0", " ").includes(source),
            );
            return !!(
              cursor &&
              target &&
              editor?.contains(document.activeElement) &&
              Math.abs(
                cursor.getBoundingClientRect().top -
                  target.getBoundingClientRect().top,
              ) < 3
            );
          },
          ja ? "return readFileSync" : "Promise.reject",
        );
        if (screenshot)
          await page.screenshot({ path: `${screenshot}-${locale}-paused.png` });

        await resume.click();
        await status.getByText(text("終了コード 0", "Exit code 0")).waitFor();
        await panel
          .getByRole("region", { name: text("標準出力", "Standard output") })
          .getByText(text("fallback report", "rejection listener ran"), {
            exact: true,
          })
          .waitFor();
        assert.deepEqual(errors, []);
        await page.close();
      }
    } finally {
      await browser.close();
      await service.shutdown();
      service.store.db.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
