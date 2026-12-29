import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Locator } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const browserTimeoutMs = 8_000;

async function color(token: Locator) {
  const deadline = performance.now() + browserTimeoutMs;
  // Monaco は差分の再描画で取得済みの span を置き換える。切り離された要素には計算済みの色がない。
  while (performance.now() < deadline) {
    const value = await token.evaluate(
      (element) =>
        element.isConnected ? getComputedStyle(element).color : null,
      undefined,
      { timeout: Math.max(1, deadline - performance.now()) },
    );
    if (value !== null) return value;
  }
  throw new Error(`描画中にトークンが置き換わり続けました: ${token}`);
}

const stylesheet = [
  "@custom-media --compact (width < 42rem);",
  "@custom-selector :--action button, [role='button'];",
  "@custom-selector :--feed #feed;",
  "/* @custom-media --comment",
  "   @custom-selector :--comment */",
  ".toolbar {",
  "  &:--action {",
  '    content: "@custom-selector :--literal";',
  "    color: #116633;",
  "  }",
  "  @media (--compact) {",
  "    display: grid;",
  "  }",
  "}",
  ".details {",
  '  button:is([data-label="a;b"]) { outline: 0; }',
  "  color/* note */: red;",
  "  --theme: { color: red; }; padding: 1px;",
  "  background:url(data:text/plain,};sample); margin: 2px;",
  '  mask:URL(\f"icon)};{.svg"\f/* " ) }; */ ); width: 1px;',
  "  color:red",
  "}",
  ".multiline {",
  "  button:hover,",
  "  a:focus {",
  "    border-color: green;",
  "  }",
  "  button:is(",
  "    .primary) {",
  "    background-color: blue;",
  "  }",
  "  outline-color /* left",
  "    right */: purple;",
  "}",
  ".poster {",
  '  cursor: url("pointer.svg" /* ) };',
  '    icon " */ ), auto;',
  "  mask: url(",
  '    "mask.svg" /* ) }; */ ); opacity: 1;',
  "}",
  "#feed { display: grid; }",
  "",
].join("\n");

async function expectPostcssColors(view: Locator) {
  const keyword = view.getByText("@custom-media", { exact: true });
  await keyword.waitFor();
  assert.equal(await color(keyword), "rgb(194, 166, 234)");
  assert.equal(
    await color(
      view
        .locator(".view-line")
        .filter({ hasText: ":--action button" })
        .getByText("@custom-selector", { exact: true }),
    ),
    "rgb(194, 166, 234)",
  );
  assert.equal(
    await color(
      view.getByText('"@custom-selector :--literal"', { exact: true }),
    ),
    "rgb(215, 187, 148)",
  );
  assert.equal(
    await color(
      view.getByText("@custom-selector :--comment */", { exact: true }),
    ),
    "rgb(125, 149, 137)",
  );
  const nested = view.locator(".view-line").filter({ hasText: "&:--action" });
  const alias = nested.getByText(":--action", { exact: true });
  assert.notEqual(
    await color(alias),
    await color(nested.getByText("&", { exact: true })),
  );
}

async function expectMultilineColors(view: Locator) {
  for (const [line, token, expected] of [
    ["border-color:", "border-color", "rgb(156, 220, 254)"],
    ["background-color:", "background-color", "rgb(156, 220, 254)"],
    ["outline-color /*", "outline-color", "rgb(156, 220, 254)"],
    ["right */: purple;", "purple", "rgb(206, 145, 120)"],
    ["cursor:", "cursor", "rgb(156, 220, 254)"],
    ["opacity:", "opacity", "rgb(156, 220, 254)"],
    ["#feed { display:", "#feed", "rgb(86, 156, 214)"],
  ] as const) {
    const element = view
      .locator(".view-line")
      .filter({ hasText: line })
      .getByText(token, { exact: true });
    assert.equal(await color(element), expected, line);
  }
}

async function expectIdSelectorColor(view: Locator) {
  const id = view
    .locator(".view-line")
    .filter({ hasText: ":--feed" })
    .getByText("#feed", { exact: true });
  assert.equal(await color(id), "rgb(86, 156, 214)");
}

test("PostCSS を外部設定の実行なしに編集中と差分の両側で色分けする", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-postcss-colors-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  try {
    await mkdir(repository);
    for (const extension of ["pcss", "postcss"])
      await writeFile(join(repository, `app.${extension}`), stylesheet);
    await writeFile(
      join(repository, "postcss.config.cjs"),
      'require("node:fs").writeFileSync(require("node:path").join(__dirname, "postcss-executed"), "yes");\nmodule.exports = { plugins: [] };\n',
    );
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const browser = await launchChromium();
    try {
      for (const [locale, extension] of [
        ["ja", "pcss"],
        ["en", "postcss"],
      ] as const) {
        const path = `app.${extension}`;
        const session = await service.api.create(
          repository,
          `PostCSS ${locale}`,
        );
        await writeFile(
          join(session.cwd, path),
          stylesheet
            .replace("width < 42rem", "width < 44rem")
            .replace("#116633", "#224466")
            .replace("border-color: green", "border-color: teal")
            .replace("outline-color /* left", "outline-color /* top")
            .replace("opacity: 1;", "opacity: 0.8;")
            .replace("#feed { display: grid; }", "#feed { display: flex; }"),
        );
        const page = await browser.newPage({
          viewport: { width: locale === "ja" ? 1400 : 1020, height: 780 },
        });
        page.setDefaultTimeout(browserTimeoutMs);
        const errors: string[] = [];
        const workers: string[] = [];
        const lintCalls: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("worker", (worker) => workers.push(worker.url()));
        await page.exposeFunction(
          "invoke",
          (method: string, ...args: unknown[]) => {
            if (method === "setDialogLanguage") return;
            if (["prepareStylelint", "runStylelint"].includes(method))
              lintCalls.push(method);
            assert(Object.hasOwn(service.api, method), method);
            const handler: unknown = Reflect.get(service.api, method);
            assert(typeof handler === "function", method);
            return Reflect.apply(handler, service.api, args);
          },
        );
        await page.addInitScript(
          ({ id, path, locale }) => {
            localStorage.setItem("grove.locale", locale);
            localStorage.setItem("current", JSON.stringify(id));
            localStorage.setItem("editing", "true");
            localStorage.setItem("selected", JSON.stringify(path));
            window.grove = { invoke: window.invoke, on: () => () => {} };
          },
          { id: session.id, path, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const editor = page.locator('.gc-file-host[aria-busy="false"]');
        await expectPostcssColors(editor);
        const declarationChecks = [
          ["color:red", "color", "rgb(156, 220, 254)"],
          ["color/* note */", "color", "rgb(156, 220, 254)"],
          ["--theme:", "padding", "rgb(156, 220, 254)"],
          ["mask:URL", "mask", "rgb(156, 220, 254)"],
          ["mask:URL", "URL", "rgb(206, 145, 120)"],
          ["mask:URL", "width", "rgb(156, 220, 254)"],
          ["background:url", "margin", "rgb(156, 220, 254)"],
          ["button:is", "button:is", "rgb(86, 156, 214)"],
          ["button:is", "outline", "rgb(156, 220, 254)"],
        ] as const;
        for (const [line, text, expected] of declarationChecks) {
          const token = editor
            .locator(".view-line")
            .filter({ hasText: line })
            .getByText(text, { exact: true });
          assert.equal(await color(token), expected, line);
        }

        await editor.getByText(".toolbar", { exact: true }).click();
        await page.keyboard.press("Control+End");
        await expectMultilineColors(editor);
        await page.keyboard.press("Control+Home");
        await expectIdSelectorColor(editor);
        const screenshots = process.env.GROVE_POSTCSS_SCREENSHOTS;
        if (screenshots)
          await page.screenshot({
            path: `${screenshots}-${locale}-editor.png`,
          });

        await page
          .getByRole("button", {
            name: locale === "ja" ? /^変更 1$/ : /^Changes 1$/,
          })
          .click();
        await page.getByTitle(path, { exact: true }).click();
        const diff = page.locator(".monaco-diff-editor.side-by-side");
        if (!(await diff.isVisible()))
          await page
            .getByTitle(locale === "ja" ? "左右に並べる" : "Side by side", {
              exact: true,
            })
            .click();
        const before = diff.locator(".original .view-lines");
        const after = diff.locator(".modified .view-lines");
        await before.getByText("#116633", { exact: true }).waitFor();
        await after.getByText("#224466", { exact: true }).waitFor();
        await expectPostcssColors(before);
        await expectPostcssColors(after);
        if (screenshots)
          await page.screenshot({ path: `${screenshots}-${locale}-diff.png` });
        await expectIdSelectorColor(before);
        await expectIdSelectorColor(after);
        await after.getByText(".toolbar", { exact: true }).click();
        await page.keyboard.press("Control+End");
        await expectMultilineColors(before);
        await expectMultilineColors(after);
        if (locale === "ja") {
          await page
            .getByRole("button", { name: "ファイル", exact: true })
            .click();
          await page.getByTitle(path, { exact: true }).click();
          await editor.getByText(".toolbar", { exact: true }).click();
          await page.keyboard.press("End");
          const unfinished = String.raw`\31`.repeat(3_000);
          await page.keyboard.insertText(`\n  ${unfinished}`);
          await editor.getByText(unfinished, { exact: true }).waitFor();
          await page.keyboard.insertText(": aqua;");
          const value = editor.getByText("aqua", { exact: true });
          await value.waitFor();
          assert.equal(await color(value), "rgb(206, 145, 120)");
          await page.keyboard.insertText('\n  mask: URL( "icon)};{.svg');
          await editor.getByText('"icon)};{.svg', { exact: true }).waitFor();
          await page.keyboard.insertText('" ); height: 3px;');
          const height = editor.getByText("height", { exact: true });
          assert.equal(await color(height), "rgb(156, 220, 254)");
        }
        assert.deepEqual(lintCalls, []);
        assert.deepEqual(
          workers.filter((url) => url.includes("css.worker")),
          [],
        );
        await assert.rejects(stat(join(session.cwd, "postcss-executed")), {
          code: "ENOENT",
        });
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
