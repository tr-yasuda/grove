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

const filename = "main.mjs";
const modulePath = "compute sample.mjs";
const outputHolder = [
  'const fs = require("node:fs");',
  'const check = setInterval(() => { if (fs.existsSync("release-cpu-output")) clearInterval(check); }, 20);',
  "setTimeout(() => process.exit(), 6000).unref();",
].join("\n");
const entry = [
  'import { spawn } from "node:child_process";',
  'import { setTimeout as delay } from "node:timers/promises";',
  'import { calculate } from "./compute sample.mjs";',
  'console.log("result", calculate());',
  'if (process.argv.includes("--hold-output")) {',
  `  spawn(process.execPath, ["-e", ${JSON.stringify(outputHolder)}], { detached: true, stdio: ["ignore", "inherit", "ignore"] }).unref();`,
  "}",
  "await delay(360);",
].join("\n");

function computation(name: string) {
  return [
    `function ${name}() {`,
    "  const stopAt = Date.now() + 240;",
    "  let result = 1;",
    "  while (Date.now() < stopAt) result = Math.sqrt(result + 3);",
    "  return result;",
    "}",
    `export { ${name} as calculate };`,
  ].join("\n");
}

test(
  "日本語と英語で CPU 計測を選び、版が一致するフレームを開き、読み込み中に結果を破棄できる",
  { timeout: 80_000 },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-node-cpu-browser-"));
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "profile.sqlite"), () => {});
    const browser = await launchChromium();
    const screenshot = process.env.GROVE_NODE_CPU_SCREENSHOTS;
    try {
      const repo = join(scratch, "repo");
      await mkdir(repo);
      await writeFile(join(repo, filename), entry);
      await writeFile(join(repo, modulePath), computation("calculateReport"));
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repo });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "base");

      for (const locale of ["ja", "en"] as const) {
        const ja = locale === "ja";
        const text = (japanese: string, english: string) =>
          ja ? japanese : english;
        const name = ja ? "calculateReport" : "calculateInvoice";
        const session = await service.api.create(repo, name);
        await writeFile(join(session.cwd, modulePath), computation(name));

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
          ({ id, locale, filename }) => {
            localStorage.setItem("grove.locale", locale);
            localStorage.setItem("current", JSON.stringify(id));
            localStorage.setItem("editing", "true");
            localStorage.setItem("selected", JSON.stringify(filename));
            window.grove = {
              invoke: Reflect.get(window, "invoke"),
              on: () => () => {},
            };
          },
          { id: session.id, locale, filename },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const launch = text(
          "Node.js を実行またはデバッグ",
          "Run or debug Node.js",
        );
        await page.getByRole("button", { name: launch, exact: true }).click();
        const dialog = page.getByRole("dialog", { name: launch });
        await dialog.getByLabel(text("モード", "Mode")).selectOption("cpu");
        await dialog
          .getByRole("button", {
            name: text("実行内容を確認", "Review launch"),
          })
          .click();
        await dialog
          .getByText(text("CPU 計測", "CPU profiling"), { exact: true })
          .waitFor();
        assert.equal(service.api.nodeRunState(session.id), undefined);
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-confirm.png`,
          });
        await dialog
          .getByRole("button", { name: text("実行を開始", "Start Node.js") })
          .click();

        const run = page.getByRole("region", {
          name: text("Node.js の実行", "Node.js run"),
        });
        await run
          .getByRole("status")
          .getByText(text("終了コード 0", "Exit code 0"))
          .waitFor();
        const measured = service.api.nodeRunState(session.id)?.cpuProfile;
        assert.equal(measured?.kind, "ready", "終了後の CPU 計測結果");
        const idle = measured.frames.find(
          (frame) => frame.functionName === "(idle)",
        );
        assert.ok(
          idle,
          `待機フレームなし（全${measured.totalSamples}サンプル、上位${measured.frames.length}件）`,
        );
        const profile = run.getByRole("region", {
          name: text("CPU 計測結果", "CPU profile"),
        });
        await profile
          .getByRole("row")
          .filter({
            has: page.getByRole("cell", {
              name: text("待機", "Idle"),
              exact: true,
            }),
          })
          .getByRole("cell", {
            name: new Intl.NumberFormat(locale).format(idle.samples),
            exact: true,
          })
          .waitFor();
        const hot = profile.getByRole("row", { name: new RegExp(name) });
        assert.match(await hot.innerText(), /\d+(?:\.\d+)?\s*%/);
        const wrongName = ja ? "calculateInvoice" : "calculateReport";
        assert.equal(
          await profile
            .getByRole("row", { name: new RegExp(wrongName) })
            .count(),
          0,
        );
        if (screenshot)
          await page.screenshot({ path: `${screenshot}-${locale}-result.png` });
        await hot.getByRole("button").click();
        await page.waitForFunction((name) => {
          const editor = document.querySelector(".gc-file-host");
          const cursor = editor?.querySelector(".cursors-layer .cursor");
          const firstLine = editor?.querySelector(".view-line");
          return !!(
            cursor &&
            firstLine?.textContent?.includes(name) &&
            editor?.contains(document.activeElement) &&
            Math.abs(
              cursor.getBoundingClientRect().top -
                firstLine.getBoundingClientRect().top,
            ) < 3
          );
        }, name);
        await writeFile(
          join(session.cwd, modulePath),
          "// Inserted after profiling.\n" + computation(name),
        );
        await hot.getByRole("button").click();
        await profile
          .getByRole("alert")
          .getByText(
            text(
              "計測したソースの位置を開けませんでした。保存した版を確認してください。",
              "Could not open the profiled location. Check the saved file version.",
            ),
          )
          .waitFor();
        assert.match(
          await page.locator(".gc-file-host .view-line").first().innerText(),
          new RegExp(name),
        );
        await page.reload();
        await page.getByRole("button", { name: launch, exact: true }).click();
        await dialog.getByLabel(text("モード", "Mode")).selectOption("cpu");
        await dialog
          .getByLabel(text("引数（JSON 配列）", "Arguments (JSON array)"))
          .fill('["--hold-output"]');
        await dialog
          .getByRole("button", {
            name: text("実行内容を確認", "Review launch"),
          })
          .click();
        const release = join(session.cwd, "release-cpu-output");
        try {
          await dialog
            .getByRole("button", { name: text("実行を開始", "Start Node.js") })
            .click();
          await run
            .getByRole("button", {
              name: text("計測結果を破棄", "Discard profile"),
            })
            .click();
          await run
            .getByText(text("計測結果を破棄中", "Discarding profile"), {
              exact: true,
            })
            .waitFor();
        } finally {
          await writeFile(release, "yes");
        }
        await profile
          .getByText(
            text(
              "この実行のサンプルを破棄しました。",
              "Samples for this run were discarded.",
            ),
            { exact: true },
          )
          .waitFor();
        assert.deepEqual(errors, []);
        await page.close();
      }
    } finally {
      await browser.close();
      try {
        await service.shutdown();
      } finally {
        service.store.db.close();
        await rm(scratch, { recursive: true, force: true });
      }
    }
  },
);
