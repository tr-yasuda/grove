import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFile,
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
import { setTimeout as pause } from "node:timers/promises";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { installStylelintFixture } from "./fixtures/editorStylelint.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const directory = "packages/theme";
const configPath = `${directory}/.stylelintrc.json`;
const saved = "/* Saved stylesheet */\n";
const draft = ".draft { color: #GGG; }\n";
const checkNames = { ja: "Stylelint で検査", en: "Check with Stylelint" };
const approveNames = { ja: "Stylelint を実行", en: "Run Stylelint" };
const editedToken = "/* current */";
const lateEdit = "/* Typed during lint */ ";
const screenshots = process.env.GROVE_POSTCSS_SCREENSHOTS;

function installPostcssStylelint(
  cwd: string,
  path: string,
  invocationLog: string,
) {
  return installStylelintFixture(
    join(cwd, directory),
    `#!${process.execPath}
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
const source = ${JSON.stringify(join(cwd, path))};
const cli = ${JSON.stringify(process.env.GROVE_TEST_STYLELINT_CLI ?? "")};
const args = process.argv.slice(2);
const input = readFileSync(0, "utf8");
assert.equal(args[args.indexOf("--stdin-filename") + 1], source);
assert.equal(
  input,
  args.includes("--ignore-path")
    ? ${JSON.stringify(lateEdit + saved + draft)}
    : ${JSON.stringify(saved + draft)},
);
appendFileSync(${JSON.stringify(invocationLog)}, ${JSON.stringify("started\n")});
if (cli) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    input, stdio: ["pipe", "inherit", "inherit"],
  });
  process.exitCode = result.status ?? 1;
} else if (args.includes("--ignore-path")) {
  assert.equal(
    readFileSync(args[args.indexOf("--ignore-path") + 1], "utf8"),
    ${JSON.stringify(path.slice(directory.length + 1) + "\n")},
  );
  process.stderr.write("[]");
} else {
  process.stderr.write(JSON.stringify([{
    source, warnings: [{
      line: 2, column: 17, rule: "color-no-invalid-hex",
      severity: "error", text: "Unexpected invalid hex color (color-no-invalid-hex)",
    }],
  }]));
  process.exitCode = 2;
}
`,
  );
}

test("PostCSS の未保存本文を元の拡張子で検査して指摘に移動する", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-postcss-check-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  try {
    await mkdir(join(repository, directory, "src"), { recursive: true });
    await writeFile(join(repository, ".gitignore"), "node_modules/\n");
    await writeFile(
      join(repository, configPath),
      JSON.stringify({
        rules: {},
        overrides: [
          {
            files: ["src/**/*.pcss", "src/**/*.postcss"],
            rules: { "color-no-invalid-hex": true },
          },
        ],
      }),
    );
    for (const extension of ["pcss", "postcss"])
      await writeFile(
        join(repository, directory, `src/app.${extension}`),
        saved,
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
        const path = `${directory}/src/app.${extension}`;
        const session = await service.api.create(
          repository,
          `PostCSS ${locale}`,
        );
        const invocationLog = join(scratch, `${locale}-lint-runs`);
        const executable = await installPostcssStylelint(
          session.cwd,
          path,
          invocationLog,
        );
        const page = await browser.newPage({
          viewport: { width: locale === "ja" ? 1400 : 1020, height: 780 },
        });
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.setDefaultTimeout(8_000);
        const lintCalls: unknown[][] = [];
        const reports: unknown[] = [];
        const completed = deferred<void>();
        const release = deferred<void>();
        let holdResult = false;
        await page.exposeFunction(
          "invoke",
          async (method: string, ...args: unknown[]) => {
            if (method === "setDialogLanguage") return;
            if (["prepareStylelint", "runStylelint"].includes(method))
              lintCalls.push([method, args[0], args[1]]);
            assert(Object.hasOwn(service.api, method), method);
            const handler: unknown = Reflect.get(service.api, method);
            assert(typeof handler === "function", method);
            const result: unknown = await Reflect.apply(
              handler,
              service.api,
              args,
            );
            if (method === "runStylelint") reports.push(result);
            if (method === "runStylelint" && holdResult) {
              completed.resolve();
              await release.promise;
            }
            return result;
          },
        );
        await page.addInitScript(
          ({ id, path, locale }) => {
            localStorage.setItem("grove.locale", locale);
            localStorage.setItem("current", JSON.stringify(id));
            localStorage.setItem("editing", "true");
            localStorage.setItem("selected", JSON.stringify(path));
            window.grove = {
              async invoke(method, ...args) {
                const result = await window.invoke(method, ...args);
                if (method === "runStylelint") {
                  const state = document.documentElement.dataset;
                  state.lintReplies = String(
                    Number(state.lintReplies ?? 0) + 1,
                  );
                }
                return result;
              },
              on: () => () => {},
            };
          },
          { id: session.id, path, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const editor = page.locator('.gc-file-host[aria-busy="false"]');
        await editor.locator(".view-line").first().click();
        await page.keyboard.press("Control+End");
        await page.keyboard.insertText(draft);
        assert.deepEqual(lintCalls, []);

        const check = page.getByRole("button", {
          name: checkNames[locale],
          exact: true,
        });
        await check.press("Enter");
        const confirm = page.getByRole("dialog", {
          name: approveNames[locale],
        });
        await confirm.getByText(path, { exact: true }).waitFor();
        await confirm.getByText(executable, { exact: true }).waitFor();
        await confirm
          .getByText(join(session.cwd, configPath), { exact: true })
          .waitFor();
        assert.deepEqual(lintCalls, [["prepareStylelint", session.id, path]]);
        await assert.rejects(stat(invocationLog), { code: "ENOENT" });
        if (screenshots)
          await page.screenshot({
            path: `${screenshots}-${locale}-approval.png`,
          });
        const approve = confirm.getByRole("button", {
          name: approveNames[locale],
          exact: true,
        });
        await approve.click();

        const problemsName = locale === "ja" ? "問題" : "Problems";
        const problems = page.getByRole("region", {
          name: problemsName,
          exact: true,
        });
        const stylelint = problems.getByRole("region", {
          name: "Stylelint",
          exact: true,
        });
        const finding = stylelint.getByRole("button", {
          name: /2:17.*color-no-invalid-hex/,
        });
        await finding.waitFor();
        if (screenshots)
          await page.screenshot({
            path: `${screenshots}-${locale}-diagnostic.png`,
          });
        await finding.press("Enter");
        await page.keyboard.insertText(editedToken);
        const changed = editor
          .locator(".view-line")
          .filter({ hasText: `${editedToken}#GGG` });
        await changed.waitFor();
        await finding.waitFor({ state: "hidden" });
        for (const _character of editedToken)
          await page.keyboard.press("Backspace");
        await changed.waitFor({ state: "hidden" });
        await editor
          .locator(".view-line")
          .filter({ hasText: draft.trim() })
          .waitFor();
        assert.equal(await readFile(join(session.cwd, path), "utf8"), saved);

        await check.click();
        await approve.waitFor();
        await appendFile(join(session.cwd, configPath), "\n");
        await approve.click();
        await stylelint
          .getByRole("alert")
          .getByText(
            locale === "ja" ? /照合できませんでした/ : /Could not verify/,
          )
          .waitFor();
        assert.equal(await readFile(invocationLog, "utf8"), "started\n");

        holdResult = true;
        try {
          await check.click();
          await approve.click();
          await Promise.race([
            completed.promise,
            pause(8_000, undefined, { ref: false }).then(() =>
              assert.fail("Stylelint の結果が届きませんでした。"),
            ),
          ]);
          await editor.locator(".view-line").first().click();
          await page.keyboard.press("Home");
          await page.keyboard.insertText(lateEdit);
          await stylelint.waitFor({ state: "hidden" });
          await page.getByTitle(problemsName, { exact: true }).click();
          await problems.waitFor({ state: "hidden" });
        } finally {
          release.resolve();
        }
        await page
          .locator('html[data-lint-replies="3"]')
          .waitFor({ state: "attached" });
        holdResult = false;
        await page.getByTitle(problemsName, { exact: true }).click();
        await problems.waitFor();
        assert.equal(
          await stylelint
            .getByRole("button", { name: /color-no-invalid-hex/ })
            .count(),
          0,
        );
        await editor
          .locator(".view-line")
          .filter({ hasText: lateEdit.trim() })
          .waitFor();
        assert.deepEqual(reports[2], reports[0]);

        const ignore = join(session.cwd, directory, ".stylelintignore");
        await writeFile(ignore, `src/app.${extension}\n`);
        await check.click();
        await confirm.getByText(ignore, { exact: true }).waitFor();
        await approve.click();
        await page
          .locator('html[data-lint-replies="4"]')
          .waitFor({ state: "attached" });
        assert.deepEqual(reports[3], { kind: "ignored" });
        await stylelint
          .getByText(
            locale === "ja"
              ? "このファイルは Stylelint の無視設定に該当します。"
              : "Stylelint ignored this file.",
            { exact: true },
          )
          .waitFor();
        assert.equal(
          await readFile(invocationLog, "utf8"),
          "started\nstarted\nstarted\n",
        );
        assert.equal(await readFile(join(session.cwd, path), "utf8"), saved);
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
