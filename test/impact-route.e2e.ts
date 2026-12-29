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
  "レビューのテスト候補から変更までの参照をたどり、保存版の行を確認する",
  { timeout: 60_000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "grove-impact-route-browser-"));
    const repository = join(root, "repo");
    const screenshots = process.env.GROVE_IMPACT_ROUTE_SCREENSHOTS;
    process.env.ADE_WORKTREES = join(root, "trees");
    const service = new Service(join(root, "sessions.sqlite"), () => {});
    try {
      mkdirSync(repository);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      const helperPath =
        "resolver-that-shares-imported-configuration-for-both-scheduled-and-on-demand-validation.ts";
      const declaration =
        'import { value } from "./core.js"; // ' + "c".repeat(24_000);
      const helper = [
        "// " + "a".repeat(317),
        "// " + "b".repeat(317),
        declaration,
        "export { value };",
        "",
      ].join("\n");
      writeFileSync(join(repository, "core.ts"), "export const value = 1;\n");
      writeFileSync(join(repository, helperPath), helper);
      writeFileSync(
        join(repository, "helper.test.ts"),
        `import { value } from "./${helperPath.slice(0, -3)}.js";\n`,
      );
      writeFileSync(
        join(repository, "quick.spec.js"),
        'import {\n  a,\n  b,\n  c,\n} from "./core.js";\n',
      );
      writeFileSync(
        join(repository, "continued.spec.js"),
        ['import "./\\', "\\", "\\", 'core.js";', ""].join("\n"),
      );
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      const session = await service.api.create(
        repository,
        "Review impact path",
      );
      writeFileSync(join(session.cwd, "core.ts"), "export const value = 2;\n");
      const { rev } = await service.api.inspect(session.id);

      const browser = await launchChromium();
      try {
        const errors: string[] = [];
        const requests: unknown[][] = [];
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
              : { width: 560, height: 660 },
          });
          page.setDefaultTimeout(10_000);
          page.on("pageerror", (error) => errors.push(error.message));
          await page.exposeFunction(
            "invoke",
            (method: string, ...args: unknown[]) => {
              if (method === "impactSource") requests.push(args);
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
          const report = page.getByRole("dialog", {
            name: ja ? "変更の影響範囲" : "Change impact",
          });
          const side = report.getByRole("region", {
            name: ja ? "比較元" : "After",
            exact: true,
          });
          const revision = ja ? session.base : rev;
          await side.getByTitle(revision, { exact: true }).waitFor();
          writeFileSync(join(session.cwd, helperPath), "// external edit\n");
          await side
            .getByRole("checkbox", {
              name: ja ? "テスト候補のみ" : "Only test candidates",
            })
            .check();
          assert.equal(
            await side.getByRole("button", { name: `${helperPath}:3` }).count(),
            0,
          );
          const candidate = side.getByRole("button", {
            name: "helper.test.ts:1",
            exact: true,
          });
          await candidate.press("Enter");
          const route = page.getByRole("dialog", {
            name: ja ? "参照経路" : "Reference path",
          });
          await route.getByTitle(revision, { exact: true }).waitFor();
          const nodes = route.getByRole("listitem");
          assert.deepEqual(await nodes.locator("code").allTextContents(), [
            "helper.test.ts",
            helperPath,
            "core.ts",
          ]);
          await route
            .getByRole("button", {
              name: ja ? `${helperPath} の3行目` : `Line 3 in ${helperPath}`,
            })
            .press("Enter");
          const selected = route.locator("mark");
          await selected.waitFor();
          assert(
            (await selected.textContent())?.trim() === `3 ${declaration}`,
            "長い宣言行も末尾まで保持します。",
          );
          assert(
            await selected.evaluate((mark) => {
              const preview = mark.closest("section")!.getBoundingClientRect();
              const first = mark.getClientRects()[0];
              return first.top >= preview.top && first.bottom <= preview.bottom;
            }),
            "前の行がそれぞれ320文字でも、開いた参照行を最初から読めます。",
          );
          assert(
            await route
              .locator(".dialog")
              .evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth),
            "長いパスを横スクロールせずに読めます。",
          );
          if (screenshots)
            await page.screenshot({ path: `${screenshots}-${locale}.png` });
          await page.keyboard.press("Tab");
          const excerpt = route.getByRole("region", {
            name: ja ? "参照行の抜粋" : "Source excerpt",
          });
          assert(
            await excerpt.evaluate(
              (preview) => document.activeElement === preview,
            ),
          );
          await page.keyboard.press("ArrowRight");
          await page.waitForFunction(
            () => (document.activeElement?.scrollLeft ?? 0) > 0,
          );
          await page.keyboard.press("Escape");
          await route.waitFor({ state: "hidden" });
          assert(
            await candidate.evaluate(
              (button) => button === document.activeElement,
            ),
          );

          for (const [path, line, body] of [
            ["quick.spec.js", 5, '} from "./core.js";'],
            ["continued.spec.js", 4, 'core.js";'],
          ] as const) {
            await side
              .getByRole("button", { name: `${path}:1`, exact: true })
              .click();
            await route.getByText("core.ts", { exact: true }).waitFor();
            assert.deepEqual(await nodes.locator("code").allTextContents(), [
              path,
              "core.ts",
            ]);
            assert.equal(await selected.count(), 0);
            await route
              .getByRole("button", {
                name: ja ? `${path} の${line}行目` : `Line ${line} in ${path}`,
              })
              .press("Enter");
            await selected.waitFor();
            assert.equal(
              (await selected.textContent())?.trim(),
              `${line} ${body}`,
            );
            await route
              .getByText(ja ? "宣言は1行目" : "Declaration starts at line 1", {
                exact: true,
              })
              .waitFor();
            if (screenshots)
              await page.screenshot({
                path: `${screenshots}-${path === "quick.spec.js" ? "multiline" : "continued"}-${locale}.png`,
              });
            await page.keyboard.press("Escape");
            await route.waitFor({ state: "hidden" });
          }
          await page.keyboard.press("Escape");
          await report.waitFor({ state: "hidden" });
          assert(
            await opener.evaluate(
              (button) => button === document.activeElement,
            ),
          );
          await page.close();
          writeFileSync(join(session.cwd, helperPath), helper);
        }
        assert.deepEqual(
          requests.map((args) => args.slice(0, 4)),
          [
            [session.id, session.base, helperPath, 3],
            [session.id, session.base, "quick.spec.js", 5],
            [session.id, session.base, "continued.spec.js", 4],
            [session.id, rev, helperPath, 3],
            [session.id, rev, "quick.spec.js", 5],
            [session.id, rev, "continued.spec.js", 4],
          ],
        );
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
