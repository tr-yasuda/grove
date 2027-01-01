import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import type {
  ConnectionStatus,
  LanguageResult,
} from "../src/modules/lsp/contracts.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { editorRequests } from "./fixtures/editorRequests.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const path = "build.yaml";

function observeCompletion(page: Page, id: string) {
  return page.addInitScript(
    ({ id, path }) => {
      localStorage.setItem("grove.locale", "ja");
      localStorage.setItem("current", JSON.stringify(id));
      localStorage.setItem("editing", "true");
      localStorage.setItem("selected", JSON.stringify(path));
      Reflect.set(window, "grove", {
        async invoke(operation: string, ...args: unknown[]) {
          const request = String(args.at(-1));
          const state = document.documentElement.dataset;
          if (operation === "languageServerQuery")
            state.completionRequest = request;
          const reply = await Reflect.get(window, "invoke")(operation, ...args);
          if (operation === "languageServerQuery")
            state.completionReply = request;
          if (operation === "languageServerCancelQuery")
            state.completionCancelled = request;
          return reply;
        },
        on: () => () => {},
      });
      const BrowserWorker = window.Worker;
      window.Worker = class extends BrowserWorker {
        constructor(scriptURL: string | URL, options?: WorkerOptions) {
          super(scriptURL, options);
          this.addEventListener(
            "message",
            ({
              data,
            }: MessageEvent<{ names?: { name: string }[] } | undefined>) => {
              if (
                !Array.isArray(data?.names) ||
                !data.names.some(({ name }) => name === "default")
              )
                return;
              // 候補を受け取るハンドラーとそれが再開する Promise の後に通知する。
              setTimeout(() => {
                document.documentElement.dataset.aliasWorkerDone = "true";
              }, 0);
            },
          );
        }
      };
    },
    { id, path },
  );
}

test("言語サーバーを待つ間に IME や複数カーソルで YAML 補完を取り消す", async (context) => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-yaml-alias-cancel-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  const requests = editorRequests(service.api);
  try {
    await mkdir(repository);
    await writeFile(
      join(repository, path),
      "before: &default red\nreference: *\nnext: untouched\n",
    );
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.api.create(repository, "YAML 補完の取り消し");
    const status: ConnectionStatus = {
      id: "fake-yaml-language-server",
      cwd: session.cwd,
      config: {
        executable: "/tmp/fake-yaml-language-server",
        args: [],
        language: "yaml",
        suffix: ".yaml",
      },
      state: "connected",
      features: ["completion"],
    };

    const browser = await launchChromium();
    try {
      for (const trigger of ["手動", "自動"] as const) {
        for (const action of ["IME 変換", "カーソル追加"] as const) {
          await context.test(
            `${trigger}補完の応答待ちに ${action}を始める`,
            async () => {
              const page = await browser.newPage();
              page.setDefaultTimeout(6_000);
              let releaseReply = () => {};
              const serverReply = new Promise<LanguageResult>((resolve) => {
                releaseReply = () => resolve({ kind: "completion", items: [] });
              });
              try {
                await page.exposeFunction(
                  "invoke",
                  (operation: string, ...args: unknown[]) => {
                    switch (operation) {
                      case "languageServerStatus":
                        return status;
                      case "languageServerSync":
                        return "synced";
                      case "languageServerQuery":
                        return serverReply;
                      case "languageServerCancelQuery":
                      case "languageServerClose":
                      case "languageServerDiagnostics":
                        return;
                      default:
                        return requests.invoke(operation, ...args);
                    }
                  },
                );

                await observeCompletion(page, session.id);
                await page.goto(
                  new URL("../dist/index.html", import.meta.url).href,
                );
                const pane = page.locator('.gc-file-host[aria-busy="false"]');
                const lines = pane.locator(".view-line");
                const widget = page.locator(".suggest-widget.visible");
                await page
                  .getByRole("button", { name: "言語サーバー", exact: true })
                  .click();
                await page
                  .getByRole("button", { name: "補完を表示", exact: true })
                  .waitFor();
                await lines.filter({ hasText: "reference:" }).click();
                await page.keyboard.press("End");
                if (trigger === "手動")
                  await page.keyboard.press("Control+Space");
                else await page.keyboard.type("d");
                await page.waitForFunction(() => {
                  const state = document.documentElement.dataset;
                  return (
                    state.aliasWorkerDone === "true" && state.completionRequest
                  );
                });
                const request = await page
                  .locator("html")
                  .getAttribute("data-completion-request");
                assert.ok(request);
                if (trigger === "手動")
                  await page
                    .locator(".suggest-widget.visible.message")
                    .waitFor();
                else assert.equal(await widget.count(), 0);

                const ime =
                  action === "IME 変換"
                    ? await page.context().newCDPSession(page)
                    : undefined;
                if (ime) {
                  await ime.send("Input.imeSetComposition", {
                    text: "に",
                    selectionStart: 1,
                    selectionEnd: 1,
                  });
                  await lines
                    .filter({ hasText: /reference:\s+\*d?に$/ })
                    .waitFor();
                } else {
                  await page.keyboard.press("Alt+Shift+ArrowDown");
                  await pane
                    .locator(".cursors-layer .cursor")
                    .nth(1)
                    .waitFor({ state: "attached" });
                }
                await page.waitForFunction(
                  (request) =>
                    document.documentElement.dataset.completionCancelled ===
                    request,
                  request,
                );
                releaseReply();
                await page.waitForFunction(
                  (request) =>
                    document.documentElement.dataset.completionReply ===
                    request,
                  request,
                );
                assert.equal(await widget.count(), 0);
                assert.equal(
                  await lines.filter({ hasText: /next:\s+untouched$/ }).count(),
                  1,
                );
                if (ime) {
                  await ime.send("Input.insertText", { text: "に" });
                  await lines
                    .filter({ hasText: /reference:\s+\*d?に$/ })
                    .waitFor();
                }
              } finally {
                releaseReply();
                await page.close();
              }
            },
          );
        }
      }
    } finally {
      await browser.close();
    }
  } finally {
    await requests.drain();
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
