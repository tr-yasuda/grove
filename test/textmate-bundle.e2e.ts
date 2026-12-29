import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Locator } from "playwright";
import { readTextMateBundle } from "../src/modules/textMate/bundle.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { textMateBundle } from "./fixtures/textMate.ts";

async function expectColor(pane: Locator, phrase: string, color: string) {
  const line = pane.locator(".view-line").filter({ hasText: phrase });
  const token = line
    .locator("[class*='gc-textmate-']")
    .filter({ hasText: phrase });
  let observed: string[] = [];
  for (let attempt = 0; attempt < 60; attempt++) {
    observed = await token.evaluateAll((elements) =>
      elements.map((element) => getComputedStyle(element).color),
    );
    if (observed.includes(color)) return;
    await delay(80);
  }
  assert(
    observed.includes(color),
    `${phrase} の色 ${JSON.stringify(observed)}。期待値 ${color}`,
  );
}

test(
  "ローカルの TextMate バンドルを確認・登録し、編集と差分に色を付ける",
  { timeout: 65_000 },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-textmate-browser-"));
    const repo = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const example =
      process.env.GROVE_TEXTMATE_OCAML_BUNDLE ??
      join(scratch, textMateBundle.name);
    if (!process.env.GROVE_TEXTMATE_OCAML_BUNDLE) {
      await mkdir(join(example, "Syntaxes"), { recursive: true });
      for (const { name, source } of textMateBundle.grammars)
        await writeFile(join(example, "Syntaxes", name), source);
    }
    const invalid = join(scratch, "Invalid.tmbundle");
    await mkdir(join(invalid, "Syntaxes"), { recursive: true });
    await writeFile(
      join(invalid, "Syntaxes", "Invalid.tmLanguage.json"),
      JSON.stringify({
        scopeName: "source.invalid",
        fileTypes: ["ml"],
        patterns: [{ match: "[" }],
      }),
    );
    const service = new Service(join(scratch, "profile.sqlite"), () => {});
    const browser = await launchChromium();
    try {
      await mkdir(repo);
      const program = "let answer = 42\n(* comment begins\ncontinues here *)\n";
      const lexer =
        "{\n(* comment begins\ncontinues here *)\n}\nrule token = parse\n| ['a'-'z']+ { IDENT }\n| ['0'-'9']+ { NUMBER }\n| eof { EOF }\n";
      await writeFile(join(repo, "sample.ml"), program);
      await writeFile(join(repo, "sample.mll"), lexer);
      await writeFile(
        join(repo, "renamable.js"),
        lexer.replace("rule token = parse", "const preserved = 1;"),
      );
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repo });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      for (const locale of ["ja", "en"] as const) {
        const select = <T>(ja: T, en: T) => (locale === "ja" ? ja : en);
        const session = await service.api.create(repo, `TextMate ${locale}`);
        const path = locale === "ja" ? "sample.ml" : "sample.mll";
        const original = locale === "ja" ? program : lexer;
        await writeFile(
          join(session.cwd, path),
          original.replace("continues here", "worktree comment"),
        );
        const page = await browser.newPage({
          viewport: { width: locale === "ja" ? 1400 : 1020, height: 760 },
        });
        page.setDefaultTimeout(8_000);
        const errors: string[] = [];
        const comparisonPaths: string[][] = [];
        let selection = example;
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("console", (message) => {
          if (/content.security.policy/i.test(message.text()))
            errors.push(message.text());
        });
        await page.exposeFunction(
          "invoke",
          (operation: string, ...args: unknown[]) => {
            if (operation === "chooseTextMateBundle")
              return readTextMateBundle(selection);
            if (operation === "setDialogLanguage") return;
            if (operation === "diff")
              comparisonPaths.push(args.slice(3).map(String));
            assert(Object.hasOwn(service.api, operation), operation);
            const method: unknown = Reflect.get(service.api, operation);
            assert(typeof method === "function");
            return Reflect.apply(method, service.api, args);
          },
        );
        await page.addInitScript(
          ({ id, path, locale }) => {
            if (window !== window.top) return;
            localStorage.setItem("grove.locale", locale);
            if (!localStorage.getItem("current")) {
              localStorage.setItem("current", JSON.stringify(id));
              localStorage.setItem("selected", JSON.stringify(path));
              localStorage.setItem("editing", "true");
            }
            window.grove = { invoke: window.invoke, on: () => () => {} };
          },
          { id: session.id, path, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const pane = page.locator('.gc-file-host[aria-busy="false"]');
        const comment = "rgb(125, 149, 137)";
        const highlight = pane.locator(".gc-textmate-comment");
        await pane
          .locator(".view-line")
          .filter({ hasText: "worktree comment" })
          .waitFor();
        assert.equal(await highlight.count(), 0);
        const openSettings = () => page.getByTestId("settings").click();
        const settings = page.getByRole("region", {
          name: select("TextMate 構文色付け", "TextMate syntax highlighting"),
        });
        const selectBundle = () =>
          settings
            .getByRole("button", {
              name: select("TextMate バンドルを選択", "Choose TextMate bundle"),
            })
            .click();
        const closeSettings = () => page.keyboard.press("Escape");
        await openSettings();
        await selectBundle();
        const registration = settings.getByRole("button", {
          name: select("バンドルを登録", "Register bundle"),
        });
        await registration.waitFor();
        assert.match(await settings.innerText(), /\.ml,.*\.mll/);
        const screenshots = process.env.GROVE_TEXTMATE_SCREENSHOTS;
        if (screenshots)
          await page.screenshot({
            path: `${screenshots}-${locale}-settings.png`,
          });
        await registration.click();
        await closeSettings();
        await expectColor(pane, "worktree comment", comment);
        if (screenshots)
          await page.screenshot({
            path: `${screenshots}-${locale}-editor.png`,
          });
        const commentLine = pane
          .locator(".view-line")
          .filter({ hasText: "worktree comment" });
        await commentLine.click();
        await page.keyboard.press("Home");
        await page.keyboard.insertText("draft ");
        await expectColor(pane, "draft worktree comment", comment);
        await openSettings();
        selection = invalid;
        await selectBundle();
        await settings.getByRole("alert").waitFor();
        await closeSettings();
        await expectColor(pane, "draft worktree comment", comment);
        await commentLine.click();
        await page.keyboard.press("Control+z");
        await expectColor(pane, "worktree comment", comment);
        assert(!(await pane.innerText()).includes("draft worktree comment"));
        await page.reload();
        await expectColor(pane, "worktree comment", comment);
        await page
          .getByRole("button", { name: select(/^変更 1$/, /^Changes 1$/) })
          .click();
        await page.getByTitle(path, { exact: true }).click();
        const diff = page.locator(".monaco-diff-editor.side-by-side");
        await expectColor(diff.locator(".original"), "continues here", comment);
        await expectColor(
          diff.locator(".modified"),
          "worktree comment",
          comment,
        );
        if (screenshots)
          await page.screenshot({ path: `${screenshots}-${locale}-diff.png` });
        await openSettings();
        const toggle = settings.getByRole("checkbox", {
          name: select("色付けを有効にする", "Enable highlighting"),
        });
        await toggle.uncheck();
        await closeSettings();
        await diff
          .locator(".gc-textmate-comment")
          .first()
          .waitFor({ state: "detached" });
        await openSettings();
        await toggle.check();
        await closeSettings();
        await expectColor(
          diff.locator(".modified"),
          "worktree comment",
          comment,
        );
        assert.equal(
          await readFile(join(session.cwd, path), "utf8"),
          original.replace("continues here", "worktree comment"),
        );
        const [oldName, newName] =
          locale === "ja"
            ? ["renamable.js", "renamed.mll"]
            : [path, "renamed.js"];
        execFileSync("git", ["mv", oldName, newName], { cwd: session.cwd });
        const renamedFile = join(session.cwd, newName);
        const renamedSource = await readFile(renamedFile, "utf8");
        await writeFile(
          renamedFile,
          renamedSource.replace(
            /rule token|const preserved = 1;/,
            "rule renamed",
          ),
        );
        const status = execFileSync(
          "git",
          ["diff", "HEAD", "--name-status", "-M"],
          { cwd: session.cwd, encoding: "utf8" },
        );
        assert.match(status, new RegExp(`R[0-9]+\t${oldName}\t${newName}`));
        await page.reload();
        await page
          .getByRole("button", {
            name: select(/^変更 [12]$/, /^Changes [12]$/),
          })
          .click();
        await page.getByTitle(newName, { exact: true }).click();
        const textMateSide = diff.locator(
          locale === "ja" ? ".modified" : ".original",
        );
        const builtInSide = diff.locator(
          locale === "ja" ? ".original" : ".modified",
        );
        await expectColor(textMateSide, "continues here", comment);
        assert(
          comparisonPaths.some(
            ([current, previous]) =>
              current === newName && previous === oldName,
          ),
          JSON.stringify(comparisonPaths),
        );
        if (screenshots)
          await page.screenshot({
            path: `${screenshots}-${locale}-rename.png`,
          });
        await builtInSide
          .locator(".view-line")
          .filter({ hasText: /continues\s+here|worktree\s+comment/ })
          .waitFor();
        assert.equal(
          await builtInSide.locator(".gc-textmate-comment").count(),
          0,
        );
        if (locale === "ja") {
          execFileSync("git", ["add", "--", newName], { cwd: session.cwd });
          const stagedTitle = "ステージ済みの差分";
          await page
            .getByRole("button", { name: stagedTitle, exact: true })
            .click();
          const staged = page.getByRole("dialog", { name: stagedTitle });
          await staged
            .getByRole("combobox", { name: "ファイル", exact: true })
            .selectOption(newName);
          const stagedDiff = staged.getByRole("region", {
            name: "ファイルの差分",
          });
          await stagedDiff
            .locator(".line-delete")
            .getByText("const preserved = 1;", { exact: true })
            .waitFor();
          assert.equal(
            await stagedDiff
              .locator(".original[data-mode-id]")
              .getAttribute("data-mode-id"),
            "grove-js",
          );
          await expectColor(
            stagedDiff.locator(".modified"),
            "continues here",
            comment,
          );
          if (screenshots)
            await page.screenshot({
              path: `${screenshots}-${locale}-staged-rename.png`,
            });
          await page.keyboard.press("Escape");
        }

        await openSettings();
        await settings
          .getByRole("button", {
            name: select("バンドルの登録を解除", "Remove bundle"),
          })
          .click();
        await closeSettings();
        await diff
          .locator(".gc-textmate-comment")
          .first()
          .waitFor({ state: "detached" });
        assert.deepEqual(errors, []);
        await page.close();
      }
    } finally {
      await browser.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
