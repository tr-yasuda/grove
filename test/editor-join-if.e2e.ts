import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const path = "report.ts";
const context = Array.from(
  { length: 120 },
  (_, index) => `// report history ${index + 1}\n`,
).join("");
const nested = "if (isReady()) {\n  if (hasOrders()) {\n    report();\n  }\n}";
const original = context + nested + "\n";
const combined =
  context + "if ((isReady()) && (hasOrders())) {\n  report();\n}\n";
const pendingEdit = "// pending edit\n";

test("選択した二重の if の差分を確認し、編集中の本文に適用して一度で元に戻す", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-join-if-browser-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  try {
    await mkdir(repository);
    await writeFile(join(repository, path), original);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const browser = await launchChromium();
    try {
      for (const locale of ["ja", "en"]) {
        const ja = locale === "ja";
        const session = await service.api.create(
          repository,
          `Join if ${locale}`,
        );
        const page = await browser.newPage({
          viewport: { width: ja ? 1360 : 920, height: 670 },
        });
        page.setDefaultTimeout(8_000);
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.exposeFunction(
          "invoke",
          (operation: string, ...args: unknown[]) => {
            if (operation === "setDialogLanguage") return;
            assert(Object.hasOwn(service.api, operation), operation);
            const handler: unknown = Reflect.get(service.api, operation);
            assert(typeof handler === "function", operation);
            return Reflect.apply(handler, service.api, args) as unknown;
          },
        );
        await page.addInitScript(
          ({ id, path, locale }) => {
            localStorage.setItem("grove.locale", locale);
            localStorage.setItem("current", JSON.stringify(id));
            localStorage.setItem("editing", "true");
            localStorage.setItem("selected", JSON.stringify(path));
            Reflect.set(window, "grove", {
              invoke: Reflect.get(window, "invoke"),
              on: () => () => {},
            });
          },
          { id: session.id, path, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const pane = page.locator('.gc-file-host[aria-busy="false"]');
        await pane.locator(".view-line").first().click();
        await page.keyboard.press("Control+Home");
        await page.keyboard.insertText(pendingEdit);
        await page.keyboard.press("Control+End");
        for (const _ of nested.split("\n")) {
          await page.keyboard.press("Shift+ArrowUp");
        }

        await page
          .getByRole("button", {
            name: ja ? "このファイルの操作" : "Actions for this file",
            exact: true,
          })
          .click();
        await page
          .getByRole("searchbox", {
            name: ja ? "ファイルの操作を検索" : "Search file actions",
          })
          .fill(ja ? "Join nested if" : "入れ子の if");
        const action = page.getByRole("button", {
          name: ja ? "入れ子の if をまとめる" : "Join nested if",
          exact: true,
        });
        await action.focus();
        await page.keyboard.press("Enter");
        const preview = page.getByRole("dialog", {
          name: ja ? "条件をまとめる差分" : "Join conditions preview",
        });
        await preview.locator('[aria-busy="false"]').waitFor();
        assert.equal(await readFile(join(session.cwd, path), "utf8"), original);
        // Monaco は差分の再描画で行要素を入れ替えるため、同じフレームで両方を測る。
        await page
          .waitForFunction(() => {
            const host = document.querySelector(
              'dialog[open] [aria-busy="false"]',
            );
            if (!host) return false;
            const changed = Array.from(
              host.querySelectorAll(".view-line"),
            ).find((line) => line.textContent?.includes("&&"));
            if (!changed?.checkVisibility({ visibilityProperty: true }))
              return false;
            const row = changed.getBoundingClientRect();
            const bounds = host.getBoundingClientRect();
            const viewport = changed
              .closest(".overflow-guard")
              ?.getBoundingClientRect();
            if (!viewport) return false;
            return (
              row.width > 0 &&
              row.height > 0 &&
              row.top >= Math.max(bounds.top, viewport.top) &&
              row.bottom <= Math.min(bounds.bottom, viewport.bottom)
            );
          })
          .catch((cause: unknown) => {
            throw new Error(
              "変換後の && を含む行が差分の表示範囲に収まりませんでした。",
              { cause },
            );
          });
        const screenshot = process.env.GROVE_JOIN_IF_SCREENSHOTS;
        if (screenshot)
          await page.screenshot({ path: `${screenshot}-${locale}.png` });
        await preview
          .getByRole("button", { name: ja ? "適用" : "Apply", exact: true })
          .click();
        await preview.waitFor({ state: "hidden" });
        await pane.locator(".view-line").filter({ hasText: "&&" }).waitFor();
        assert.equal(await readFile(join(session.cwd, path), "utf8"), original);
        await page.waitForFunction(
          () => !!document.activeElement?.closest(".gc-file-host"),
        );
        await page.keyboard.press("Control+z");
        await pane.locator(".view-line").filter({ hasText: "&&" }).waitFor({
          state: "hidden",
        });
        await page.keyboard.press("Control+s");
        await page
          .getByText(ja ? "保存済み" : "Saved", { exact: true })
          .waitFor();
        assert.equal(
          await readFile(join(session.cwd, path), "utf8"),
          pendingEdit + original,
        );
        assert.equal(await readFile(join(repository, path), "utf8"), original);

        await page.keyboard.press("Control+y");
        await pane.locator(".view-line").filter({ hasText: "&&" }).waitFor();
        await page.keyboard.press("Control+s");
        await page
          .getByText(ja ? "保存済み" : "Saved", { exact: true })
          .waitFor();
        assert.equal(
          await readFile(join(session.cwd, path), "utf8"),
          pendingEdit + combined,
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
