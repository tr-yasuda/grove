import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { browserSignal } from "./browserSignal.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const operationTimeoutMs = 10_000;

const filename = "inspect.mjs";
const source = `
import vm from "node:vm";

function examine(payload) {
  debugger;
  console.log(payload.profile.tags[0]);
}

function caller() {
  const callerOnly = 11;
  const profile = { tags: ["検証済み"] };
  const payload = {
    profile,
    get computed() { throw Error("getter was invoked"); },
    proxy: new Proxy({}, { ownKeys() { throw Error("proxy was invoked"); } }),
    largeArray: new Uint8Array(125000),
  };
  payload.self = payload;
  examine(payload);
  return callerOnly;
}

caller();
vm.runInNewContext("const vmValue = 21; debugger;");
`.trimStart();

test(
  "停止中にキーボードで値を展開し、フレーム移動後は遅い応答を捨てる",
  { timeout: 80_000 },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-node-values-"));
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "profile.sqlite"), () => {});
    const browser = await launchChromium();
    try {
      const repo = join(scratch, "repo");
      await mkdir(repo);
      await writeFile(join(repo, filename), source);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repo });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "base");

      for (const locale of ["ja", "en"] as const) {
        const session = await service.api.create(repo, "Node.js");
        const ja = locale === "ja";
        const text = (japanese: string, english: string) =>
          ja ? japanese : english;
        const page = await browser.newPage({
          viewport: { width: ja ? 1440 : 940, height: 790 },
        });
        page.setDefaultTimeout(operationTimeoutMs);
        const errors: Error[] = [];
        page.on("pageerror", (error) => errors.push(error));
        const replied = browserSignal("変数の展開結果", operationTimeoutMs);
        const deliver = deferred<void>();
        let expansions = 0;
        let injectedFailure = false;
        const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
          ...service.api,
          inspectNodeValue: async (...args) => {
            const expansion = ++expansions;
            const inspect = async () => {
              const result = await service.api.inspectNodeValue(...args);
              if (JSON.stringify(result)?.includes("objectId")) {
                const error = Error(
                  "変数の展開結果に objectId が含まれています。",
                );
                errors.push(error);
                throw error;
              }
              if (
                expansion <= 2 &&
                !result?.properties.some(({ name }) => name === "computed")
              )
                throw Error("展開結果に computed がありません。");
              return result;
            };
            const result = await (expansion === 1
              ? inspect().catch(replied.fail)
              : inspect());
            if (expansion === 1) {
              replied.resolve();
              await deliver.promise;
            } else if (expansion === 2) {
              injectedFailure = true;
              throw Error("応答を受信できませんでした。");
            }
            return result;
          },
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
              invoke: async (operation, ...args) => {
                const result = await window.invoke(operation, ...args);
                if (operation === "inspectNodeValue")
                  document.body.dataset.expansionReceived = "true";
                return result;
              },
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
        await dialog.getByLabel(text("モード", "Mode")).selectOption("debug");
        await dialog
          .getByLabel(text("停止点の行番号", "Breakpoint lines"))
          .fill("");
        await dialog
          .getByRole("button", {
            name: text("実行内容を確認", "Review launch"),
          })
          .click();
        await dialog
          .getByRole("button", {
            name: text("実行を開始", "Start Node.js"),
          })
          .click();

        const panel = page.getByRole("region", {
          name: text("Node.js の実行", "Node.js run"),
        });
        const resume = panel.getByRole("button", {
          name: text("再開", "Resume"),
          exact: true,
        });
        await panel
          .getByRole("status")
          .getByText(text("一時停止中", "Paused"))
          .waitFor();
        await resume.click();
        const stack = panel.getByRole("region", {
          name: text("コールスタック", "Call stack"),
        });
        const examine = stack.getByRole("button", {
          name: /^examine.*inspect\.mjs/,
        });
        await examine.waitFor();
        const variables = panel.getByRole("region", {
          name: text("変数", "Variables"),
        });
        const expand = (name: string) =>
          variables.getByRole("button", {
            name: text(`${name} を展開`, `Expand ${name}`),
            exact: true,
          });
        const collapse = (name: string) =>
          variables.getByRole("button", {
            name: text(`${name} を折りたたむ`, `Collapse ${name}`),
            exact: true,
          });

        const caller = stack.getByRole("button", {
          name: /^caller.*inspect\.mjs/,
        });
        const payload = expand("payload");
        try {
          await payload.focus();
          await page.keyboard.press("Enter");
          await replied.wait();
          await caller.click();
          await variables.getByText("callerOnly", { exact: true }).waitFor();
        } finally {
          deliver.resolve();
        }
        await page.waitForFunction(
          () => document.body.dataset.expansionReceived === "true",
        );
        assert(
          await caller.evaluate((button) => document.activeElement === button),
        );
        assert.equal(
          await variables.getByText("computed", { exact: true }).count(),
          0,
        );
        await examine.click();
        await expand("payload").click();
        await variables
          .getByRole("alert")
          .getByText(
            text(
              "値を取得できませんでした。閉じてから再度展開してください。",
              "Could not read this value. Collapse and expand it to retry.",
            ),
          )
          .waitFor();
        assert(injectedFailure);
        await collapse("payload").click();
        await expand("payload").focus();
        await page.keyboard.press("Space");
        await expand("profile").click();
        await expand("tags").click();
        await variables.getByText('"検証済み"', { exact: true }).waitFor();
        await variables
          .getByText(text("循環参照", "Circular reference"), {
            exact: true,
          })
          .waitFor();
        await variables
          .getByText(text("アクセサー", "Accessor"), {
            exact: true,
          })
          .waitFor();
        await variables
          .getByText(text("展開できません", "Cannot be expanded"), {
            exact: true,
          })
          .waitFor();
        const tooLarge = variables.getByText(
          text("要素数が上限を超えています", "Too many indexed elements"),
          {
            exact: true,
          },
        );
        await tooLarge.waitFor();
        assert(
          await variables.evaluate(
            (region) => region.scrollWidth <= region.clientWidth + 1,
          ),
        );

        if (!ja) {
          const stackBox = await stack.boundingBox();
          const variablesBox = await variables.boundingBox();
          assert(stackBox && variablesBox);
          assert(variablesBox.y >= stackBox.y + stackBox.height);
          for (const label of ["largeArray", "Uint8Array(125000)"]) {
            const lines = await variables
              .getByText(label, { exact: true })
              .evaluate((element) => {
                const text = document.createRange();
                text.selectNodeContents(element);
                return text.getClientRects().length;
              });
            assert.equal(lines, 1);
          }
        }

        const screenshot = process.env.GROVE_NODE_VALUES_SCREENSHOTS;
        if (screenshot) {
          await collapse("tags").scrollIntoViewIfNeeded();
          await page.screenshot({ path: `${screenshot}-${locale}.png` });
          await tooLarge.scrollIntoViewIfNeeded();
          await page.screenshot({ path: `${screenshot}-${locale}-limits.png` });
        }
        await resume.click();
        await variables
          .getByText(
            text(
              "別の JavaScript 実行コンテキストの変数は表示できません。",
              "Variables in another JavaScript execution context are unavailable.",
            ),
          )
          .waitFor();
        await collapse("tags").waitFor({ state: "hidden" });
        await resume.click();
        await panel
          .getByRole("status")
          .getByText(text("終了コード 0", "Exit code 0"))
          .waitFor();
        await variables.waitFor({ state: "hidden" });
        await panel
          .getByRole("region", { name: text("標準出力", "Standard output") })
          .getByText("検証済み", { exact: true })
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
