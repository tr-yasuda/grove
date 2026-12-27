import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

test(
  "レビューで循環の追加と解消をそれぞれの版の宣言行から確認する",
  { timeout: 60_000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "grove-source-cycles-browser-"));
    const repository = join(root, "repo");
    const screenshots = process.env.GROVE_SOURCE_CYCLES_SCREENSHOTS;
    process.env.ADE_WORKTREES = join(root, "trees");
    const service = new Service(join(root, "sessions.sqlite"), () => {});
    try {
      mkdirSync(repository);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      writeFileSync(join(repository, "api.ts"), "export type Api = string;\n");
      writeFileSync(
        join(repository, "types.ts"),
        '\nexport type { Api } from "./api.js";\n',
      );
      writeFileSync(
        join(repository, "legacy.ts"),
        '\nimport "./metrics.js";\n',
      );
      writeFileSync(join(repository, "metrics.ts"), 'import "./legacy.js";\n');
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      const session = await service.api.create(
        repository,
        "Review source cycles",
      );
      writeFileSync(
        join(session.cwd, "api.ts"),
        'export type Api = string;\n\nimport type {} from "./types.js";\n',
      );
      writeFileSync(
        join(session.cwd, "legacy.ts"),
        "export const legacy = true;\n",
      );
      const { rev } = await service.api.inspect(session.id);

      const browser = await launchChromium();
      try {
        const errors: string[] = [];
        const comparisons: unknown[][] = [];
        const handlers = {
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
        for (const locale of ["ja", "en"] as const) {
          const ja = locale === "ja";
          const page = await browser.newPage({
            viewport: ja
              ? { width: 1320, height: 780 }
              : { width: 720, height: 680 },
          });
          page.setDefaultTimeout(10_000);
          page.on("pageerror", (error) => errors.push(error.message));
          await page.exposeFunction(
            "invoke",
            (method: string, ...args: unknown[]) => {
              if (method === "impact") comparisons.push(args);
              return dispatchDesktopRequest(handlers, method, args);
            },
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
          const opener = page.getByRole("button", {
            name: ja ? "影響範囲" : "Impact",
            exact: true,
          });
          await opener.press("Enter");
          const dialog = page.getByRole("dialog", {
            name: ja ? "変更の影響範囲" : "Change impact",
          });
          const cycles = dialog.getByRole("region", {
            name: ja ? "循環するソース参照" : "Circular source references",
          });
          const introduced = cycles.getByRole("region", {
            name: ja ? "追加された循環参照" : "Added circular references",
          });
          await introduced.getByText("api.ts:3", { exact: true }).waitFor();
          await introduced.getByText("types.ts:2", { exact: true }).waitFor();
          await introduced.getByTitle(rev, { exact: true }).waitFor();
          const resolved = cycles.getByRole("region", {
            name: ja ? "解消された循環参照" : "Removed circular references",
          });
          await resolved.getByText("legacy.ts:2", { exact: true }).waitFor();
          await resolved.getByText("metrics.ts:1", { exact: true }).waitFor();
          await resolved.getByTitle(session.base, { exact: true }).waitFor();
          const before = dialog.getByRole("region", {
            name: ja ? "比較元" : "Before",
            exact: true,
          });
          const after = dialog.getByRole("region", {
            name: ja ? "比較先" : "After",
            exact: true,
          });
          await before.getByTitle(session.base, { exact: true }).waitFor();
          await after.getByTitle(rev, { exact: true }).waitFor();
          const [resolvedX, introducedX, beforeX, afterX] = await Promise.all(
            [resolved, introduced, before, after].map((region) =>
              region.evaluate(
                (section) => section.getBoundingClientRect().left,
              ),
            ),
          );
          assert(beforeX < afterX, "参照一覧は左が比較元、右が比較先です。");
          assert(
            Math.abs(resolvedX - beforeX) < 1 &&
              Math.abs(introducedX - afterX) < 1,
            "循環と参照一覧の左右に同じ版を表示します。",
          );
          const testFilter = before.getByRole("checkbox", {
            name: ja ? "テスト候補のみ" : "Only test candidates",
          });
          const gap = await testFilter.evaluate((checkbox) => {
            const caption = checkbox.nextElementSibling;
            if (!caption) throw Error("フィルター名を表示できません。");
            return (
              caption.getBoundingClientRect().left -
              checkbox.getBoundingClientRect().right
            );
          });
          assert(gap >= 0 && gap < 14);
          const cyclePathFont = await introduced
            .getByText("api.ts:3", { exact: true })
            .evaluate((path) => getComputedStyle(path).fontSize);
          const impactPathFont = await before
            .getByText("types.ts:2", { exact: true })
            .evaluate((path) => getComputedStyle(path).fontSize);
          assert.equal(cyclePathFont, impactPathFont);
          if (screenshots)
            await page.screenshot({ path: `${screenshots}-${locale}.png` });
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          assert(
            await opener.evaluate(
              (button) => button === document.activeElement,
            ),
          );
          await page.close();
        }
        assert.deepEqual(comparisons, [
          [session.id, session.base, rev],
          [session.id, session.base, rev],
        ]);
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
    } finally {
      await service.shutdown();
      service.store.db.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
