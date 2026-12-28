import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const path = "screen.mts";
const initial = "export {};\n";
const specifier = 'import { widget } from "widget";';
const declaration = "export declare const widget: { readonly name: string };";
const location = "node_modules/.pnpm/widget@1.2.3/node_modules/widget";
const screenshots = process.env.GROVE_DEPENDENCY_TYPES_SCREENSHOTS;

for (const locale of ["ja", "en"] as const) {
  test(`未保存の import から同じ作業ツリーの型宣言を開く (${locale})`, async () => {
    const scratch = realpathSync(
      mkdtempSync(join(tmpdir(), "grove-dependency-type-")),
    );
    const previous = process.env.ADE_WORKTREES;
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    try {
      const repo = join(scratch, "repo");
      mkdirSync(repo);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repo });
      git("init", "-q");
      writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
      writeFileSync(join(repo, path), initial);
      writeFileSync(
        join(repo, "tsconfig.json"),
        '{"compilerOptions":{"module":"nodenext"}}',
      );
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "初期版");
      const session = await service.api.create(repo, "型宣言を確認");
      const dependency = join(session.cwd, location);
      mkdirSync(dependency, { recursive: true });
      writeFileSync(
        join(dependency, "package.json"),
        JSON.stringify({
          name: "widget",
          version: "1.2.3",
          exports: { import: { types: "./index.d.mts" } },
        }),
      );
      writeFileSync(join(dependency, "index.d.mts"), declaration);
      symlinkSync(
        ".pnpm/widget@1.2.3/node_modules/widget",
        join(session.cwd, "node_modules/widget"),
        "dir",
      );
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
        const page = await browser.newPage({
          viewport: { width: locale === "ja" ? 1360 : 760, height: 820 },
        });
        page.setDefaultTimeout(10_000);
        await page.exposeFunction(
          "invoke",
          (method: string, ...args: unknown[]) =>
            dispatchDesktopRequest(handlers, method, args),
        );
        await page.addInitScript(
          ({ locale, current, selected }) => {
            localStorage.setItem("grove.locale", locale);
            localStorage.setItem("current", JSON.stringify(current));
            localStorage.setItem("selected", JSON.stringify(selected));
            localStorage.setItem("editing", "true");
            window.grove = {
              invoke: (method, ...args) => window.invoke(method, ...args),
              on: () => () => {},
            };
          },
          { locale, current: session.id, selected: path },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const editor = page.locator('.grove-code .gc-host[aria-busy="false"]');
        await editor.locator(".view-line").first().click();
        await page.keyboard.press("Control+End");
        await page.keyboard.insertText(specifier);
        for (let step = 0; step < 4; step++)
          await page.keyboard.press("ArrowLeft");
        const title =
          locale === "ja" ? "依存の型宣言" : "Dependency type declaration";
        const inspect = page.getByRole("button", { name: title, exact: true });
        await inspect.click();
        const panel = page.getByRole("region", { name: title });
        await panel.getByText(declaration, { exact: true }).waitFor();
        for (const details of [
          "widget (import)",
          "5.9.3",
          "tsconfig.json",
          "widget@1.2.3",
          `${location}/index.d.mts`,
        ])
          await panel.getByText(details, { exact: true }).waitFor();
        assert.equal(readFileSync(join(session.cwd, path), "utf8"), initial);
        if (screenshots)
          await page.screenshot({ path: `${screenshots}-${locale}.png` });
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "hidden" });
        assert(
          await page.evaluate(() =>
            Boolean(document.activeElement?.closest(".monaco-editor")),
          ),
        );
      } finally {
        await browser.close();
      }
    } finally {
      await service.shutdown();
      service.store.db.close();
      rmSync(scratch, { recursive: true, force: true });
      if (previous === undefined) delete process.env.ADE_WORKTREES;
      else process.env.ADE_WORKTREES = previous;
    }
  });
}
