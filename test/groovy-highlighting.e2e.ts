import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { errors as playwrightErrors, type Locator } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const browserTimeoutMs = 8_000;
const plain = "rgb(215, 223, 219)";
const keyword = "rgb(194, 166, 234)";
const string = "rgb(215, 187, 148)";
const number = "rgb(140, 204, 176)";
const comment = "rgb(125, 149, 137)";
const interpolation = "rgb(116, 176, 223)";

async function expectColor(
  view: Locator,
  marker: string,
  text: string,
  expected: string,
) {
  const line = view.locator(".view-line").filter({ hasText: marker });
  await line.waitFor();
  const deadline = performance.now() + browserTimeoutMs;
  let colors: string[] = [];
  while (performance.now() < deadline) {
    try {
      colors = await line.evaluate(
        (element, text) => {
          const painted = Array.from(
            element.querySelectorAll("span span"),
            (span) => ({
              text: span.textContent?.replaceAll("\u00a0", " ") ?? "",
              color: getComputedStyle(span).color,
            }),
          );
          const lineText = painted.map((span) => span.text).join("");
          const start = lineText.indexOf(text);
          if (start === -1) return [];
          return [
            ...new Set(
              painted
                .flatMap((span) =>
                  Array<string>(span.text.length).fill(span.color),
                )
                .slice(start, start + text.length),
            ),
          ];
        },
        text,
        { timeout: Math.max(1, deadline - performance.now()) },
      );
    } catch (error) {
      if (error instanceof playwrightErrors.TimeoutError) break;
      throw error;
    }
    if (colors.length === 1 && colors[0] === expected) return;
  }
  assert.deepEqual(colors, [expected], marker + " の " + text);
}

test("Groovy と Gradle の文字列をエディターと差分の両表示で色分けする", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-groovy-colors-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const executed = join(scratch, "groovy-executed");
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  const kotlinPath = "build.gradle.kts";
  const commonBefore = [
    " \t#!/usr/bin/env groovy",
    '#! header """',
    "new File('" + executed + "').text = 'executed'",
    'def banner = """old heading',
    "def oldBoundary = 101",
    'old ending"""',
    "def ratio = (63",
    "  / 7 / 3) // division",
    "def pattern = /left",
    "pattern tail/",
    "def path = $/old/path $project.name",
    "before interpolation ${7 * 13} /$",
  ].join("\n");
  const commonAfter = commonBefore
    .replace(
      '"""old heading\ndef oldBoundary = 101\nold ending"""',
      '"""new heading"""\ndef newBoundary = 102\n// new ending',
    )
    .replace("/left\npattern tail/", "/right\npattern last/")
    .replace("old/path", "new/path")
    .replace("before interpolation ${7 * 13}", "after interpolation ${7 * 17}");
  const kotlinBefore = "val oldCount = 501\n";
  const examples = [
    {
      locale: "ja",
      path: "Example.groovy",
      dividend: "values.default",
      declaration: "def values = [default: 16]",
      quotient: 8,
    },
    {
      locale: "en",
      path: "build.gradle",
      dividend: "var",
      declaration: "def var = 8",
      quotient: 4,
    },
  ] as const;
  const versions = examples.map(
    ({ declaration, dividend, quotient, ...example }) => {
      const division = "assert " + dividend + " / 2 == " + quotient;
      const following = [
        declaration,
        division,
        "def last = 'groovy literal'",
        'def longText = """',
        "long body " + "x".repeat(20_000) + '"""',
        "def resumed = 42",
        "",
      ].join("\n");
      return {
        ...example,
        division,
        before: commonBefore + "\n" + following,
        after: commonAfter + "\n" + following,
      };
    },
  );
  try {
    await mkdir(repository);
    for (const { path, before } of versions)
      await writeFile(join(repository, path), before);
    await writeFile(join(repository, kotlinPath), kotlinBefore);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const browser = await launchChromium();
    try {
      for (const { locale, path, after, division } of versions) {
        const session = await service.api.create(
          repository,
          "Groovy " + locale,
        );
        await writeFile(join(session.cwd, path), after);
        await writeFile(join(session.cwd, kotlinPath), "val nextCount = 502\n");
        const page = await browser.newPage({
          viewport: { width: locale === "ja" ? 1440 : 1160, height: 780 },
        });
        page.setDefaultTimeout(browserTimeoutMs);
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.exposeFunction(
          "invoke",
          (method: string, ...args: unknown[]) => {
            if (method === "setDialogLanguage") return;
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
        await expectColor(
          editor,
          "/usr/bin/env groovy",
          "#!/usr/bin/env groovy",
          comment,
        );
        await expectColor(editor, "#! header", '#! header """', comment);
        await expectColor(editor, "groovy-executed", "new", keyword);
        await expectColor(editor, division, "2", number);
        await expectColor(editor, "last = 'groovy literal'", "def", keyword);
        await expectColor(
          editor,
          "last = 'groovy literal'",
          "'groovy literal'",
          string,
        );
        await expectColor(editor, "long body", "long body", plain);
        await expectColor(editor, "resumed", "def", keyword);
        await expectColor(editor, "newBoundary", "def", keyword);
        await expectColor(editor, "division", "7", number);
        await expectColor(editor, "division", "// division", comment);
        await expectColor(editor, "pattern last", "pattern last/", string);
        await expectColor(editor, "new/path", "$project.name", interpolation);
        await expectColor(editor, "after interpolation", "17", number);
        const screenshots = process.env.GROVE_GROOVY_SCREENSHOTS;
        if (screenshots)
          await page.screenshot({
            path: screenshots + "-" + locale + "-editor.png",
          });

        await page.getByTitle(kotlinPath, { exact: true }).click();
        await expectColor(editor, "nextCount", "val", keyword);

        await page
          .getByRole("button", {
            name: locale === "ja" ? /^変更 2$/ : /^Changes 2$/,
          })
          .click();
        await page.getByTitle(path, { exact: true }).click();
        await page
          .getByTitle(locale === "ja" ? "左右に並べる" : "Side by side", {
            exact: true,
          })
          .click();
        const split = page.locator(".monaco-diff-editor.side-by-side");
        const original = split.locator(".original .view-lines");
        const modified = split.locator(".modified .view-lines");
        await expectColor(
          original,
          "oldBoundary",
          "def oldBoundary = 101",
          string,
        );
        await expectColor(modified, "newBoundary", "def", keyword);
        await expectColor(original, "before interpolation", "13", number);
        await expectColor(modified, "after interpolation", "17", number);
        await expectColor(original, division, "2", number);
        await expectColor(modified, division, "2", number);
        if (screenshots)
          await page.screenshot({
            path: screenshots + "-" + locale + "-split.png",
          });

        await page
          .getByTitle(locale === "ja" ? "統合表示" : "Unified", {
            exact: true,
          })
          .click();
        const unified = page.locator(".monaco-diff-editor:not(.side-by-side)");
        const deleted = unified.locator(".modified .line-delete-selectable");
        await expectColor(
          deleted,
          "oldBoundary",
          "def oldBoundary = 101",
          string,
        );
        await expectColor(
          unified.locator(".modified"),
          "newBoundary",
          "def",
          keyword,
        );
        if (screenshots)
          await page.screenshot({
            path: screenshots + "-" + locale + "-unified.png",
          });
        await page.getByTitle(kotlinPath, { exact: true }).click();
        await expectColor(deleted, "oldCount", "val", keyword);
        await expectColor(
          unified.locator(".modified"),
          "nextCount",
          "val",
          keyword,
        );

        if (locale === "ja") {
          await page
            .getByRole("button", { name: "ファイル", exact: true })
            .click();
          await page.getByTitle(path, { exact: true }).click();
          await editor
            .locator(".view-line")
            .filter({ hasText: "new heading" })
            .click();
          await page.keyboard.press("End");
          await page.keyboard.press("Backspace");
          await page.keyboard.press("Backspace");
          await page.keyboard.press("Backspace");
          await expectColor(
            editor,
            "newBoundary",
            "def newBoundary = 102",
            string,
          );
          await page.keyboard.insertText('"""');
          await expectColor(editor, "newBoundary", "def", keyword);
          assert.equal(await readFile(join(session.cwd, path), "utf8"), after);
        }

        assert.deepEqual(errors, []);
        await assert.rejects(stat(executed), { code: "ENOENT" });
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
