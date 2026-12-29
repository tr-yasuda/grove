import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const sourcePath = "apps/checkout/src/main.ts";
const destination =
  "apps/checkout/local/寄付の合計と明細を表示するコンポーネント.ts";
const replacement = destination.replace("/local/", "/replacement/");
const specifier = "@/寄付の合計と明細を表示するコンポーネント";
const source = `import { total } from "${specifier}";\nexport const view = total;\n`;
const configPath = "apps/checkout/webpack.config.cjs";
const childConfig = (directory: string) => `const path = require("node:path");
module.exports = {
  resolve: {
    extensions: [".ts", "..."],
    alias: { "@": path.resolve(__dirname, "${directory}") },
  },
};
`;

for (const locale of ["ja", "en"] as const) {
  test(`Webpack の子プロジェクトの別名からファイルを開く (${locale})`, async () => {
    const scratch = await realpath(
      await mkdtemp(join(tmpdir(), "grove-webpack-alias-")),
    );
    const previous = process.env.ADE_WORKTREES;
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    try {
      const repo = join(scratch, "repo");
      await mkdir(repo);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repo });
      git("init", "-q");
      for (const [path, content] of Object.entries({
        [sourcePath]: source,
        [destination]: 'export const total = "local total";\n',
        [replacement]: 'export const total = "replacement total";\n',
        [configPath]: childConfig("local"),
        "webpack.config.cjs": childConfig("root"),
        [`root/${specifier.slice(2)}.ts`]:
          'export const total = "root total";\n',
      })) {
        await mkdir(dirname(join(repo, path)), { recursive: true });
        await writeFile(join(repo, path), content);
      }
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "初期版");
      const session = await service.api.create(repo, "別名から開く");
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
        page.setDefaultTimeout(8_000);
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
          { locale, current: session.id, selected: sourcePath },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const editor = page.locator('.grove-code .gc-host[aria-busy="false"]');
        const cursorOnImport = async () => {
          await editor.locator(".view-line").first().click();
          await page.keyboard.press("Control+Home");
          for (let step = 0; step < 'import { total } from "@/'.length; step++)
            await page.keyboard.press("ArrowRight");
        };
        await cursorOnImport();
        const definition = page.getByRole("button", {
          name: locale === "ja" ? "定義を調べる" : "Find definition",
          exact: true,
        });
        await definition.click();
        const panel = page.getByRole("region", {
          name: locale === "ja" ? "シンボルの検索結果" : "Symbol results",
        });
        await panel.getByText(configPath, { exact: false }).waitFor();
        const open = (path: string) =>
          panel.getByRole("button", {
            name:
              locale === "ja" ? `${path}:1:1 の行へ移動` : `Go to ${path}:1:1`,
          });
        await open(destination).waitFor();
        assert(
          await panel.evaluate(
            (element) => element.scrollWidth === element.clientWidth,
          ),
        );
        const screenshot = process.env.GROVE_WEBPACK_ALIAS_SCREENSHOTS;
        if (screenshot)
          await page.screenshot({ path: `${screenshot}-${locale}.png` });

        if (locale === "ja") {
          await page.keyboard.press("Escape");
          await panel.waitFor({ state: "hidden" });
          assert(
            await page.evaluate(() =>
              Boolean(document.activeElement?.closest(".monaco-editor")),
            ),
          );
          await page.keyboard.press("Control+End");
          await page.keyboard.insertText("// draft to keep");
          await cursorOnImport();
          await definition.click();
          await open(destination).click();
          await panel
            .getByRole("alert")
            .getByText(
              "編集中のファイルを保存してから、もう一度検索してください。",
            )
            .waitFor();
          await editor
            .getByText("// draft to keep", { exact: false })
            .waitFor();
          assert.equal(
            await readFile(join(session.cwd, sourcePath), "utf8"),
            source,
          );
          await page.keyboard.press("Escape");
          const editorPanel = page.locator(".grove-code");
          await editorPanel
            .getByRole("button", { name: "保存", exact: true })
            .click();
          await editorPanel.getByText("保存済み", { exact: true }).waitFor();
          await cursorOnImport();
          await definition.click();
          await open(destination).click();
          await editor.getByText("local total", { exact: false }).waitFor();
        } else {
          await writeFile(
            join(session.cwd, sourcePath),
            'import "@/external-change";\n',
          );
          await definition.click();
          await panel
            .getByText("The file changed. Reopen it and search again.")
            .waitFor();
          assert.equal(await open(destination).count(), 0);
          await writeFile(join(session.cwd, sourcePath), source);
          await definition.click();
          await open(destination).waitFor();
          await writeFile(
            join(session.cwd, configPath),
            childConfig("replacement"),
          );
          await open(destination).click();
          await panel
            .getByRole("alert")
            .getByText(
              "The Webpack configuration or destination changed. Search again.",
            )
            .waitFor();
          await editor
            .getByText("export const view", { exact: false })
            .waitFor();
          await definition.click();
          await open(replacement).click();
          await editor
            .getByText("replacement total", { exact: false })
            .waitFor();
        }
        assert.equal(
          await readFile(join(session.cwd, sourcePath), "utf8"),
          locale === "ja" ? source + "// draft to keep" : source,
        );
      } finally {
        await browser.close();
      }
    } finally {
      await service.shutdown();
      service.store.db.close();
      await rm(scratch, { recursive: true, force: true });
      if (previous === undefined) delete process.env.ADE_WORKTREES;
      else process.env.ADE_WORKTREES = previous;
    }
  });
}
