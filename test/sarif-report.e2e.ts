import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Browser } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = mkdtempSync(join(tmpdir(), "grove-sarif-browser-"));
const repository = join(scratch, "repository");
const sourcePath = "ui/features/build/CoverageFileEntry.tsx";
const source = readFileSync(
  new URL(`../${sourcePath}`, import.meta.url),
  "utf8",
);
const currentSource =
  "// 解析後の作業ツリー\n" +
  source.replace("const jacoco =", "const changedJacoco =");
const screenshots = process.env.GROVE_SARIF_SCREENSHOTS;
const repositoryUri = pathToFileURL(repository).href;
process.env.ADE_WORKTREES = join(scratch, "trees");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
let browser: Browser | undefined;

try {
  mkdirSync(join(repository, dirname(sourcePath)), { recursive: true });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git(
    repository,
    "init",
    "-qb",
    "main",
    "--template=",
    "--object-format=sha256",
  );
  writeFileSync(join(repository, sourcePath), source);
  writeFileSync(join(repository, "emoji.ts"), "// A😀B\r\n");
  symlinkSync("emoji.ts", join(repository, "linked.ts"));
  git(repository, "add", "--", sourcePath, "emoji.ts", "linked.ts");
  git(repository, ...testGitIdentity, "commit", "-qm", "静的解析時の版");
  const revision = git(repository, "rev-parse", "HEAD");
  const session = await service.api.create(repository, "SARIF レポート");
  const oxlint = spawnSync(
    fileURLToPath(new URL("../node_modules/.bin/oxlint", import.meta.url)),
    [
      "--threads",
      "1",
      "-A",
      "all",
      "-D",
      "no-ternary",
      "--format",
      "sarif",
      sourcePath,
    ],
    { cwd: session.cwd, encoding: "utf8" },
  );
  assert.equal(oxlint.status, 1, oxlint.stderr);
  assert.match(oxlint.stdout, /Unexpected use of ternary expression/);
  writeFileSync(join(session.cwd, "analysis.sarif"), oxlint.stdout);
  writeFileSync(join(session.cwd, sourcePath), currentSource);
  writeFileSync(
    join(session.cwd, "recorded.sarif"),
    JSON.stringify({
      version: "2.1.0",
      runs: [
        {
          tool: { driver: { name: "example" } },
          originalUriBaseIds: { ROOT: { uri: "file:///ci/project/" } },
          versionControlProvenance: [
            {
              repositoryUri,
              revisionId: revision,
              mappedTo: { uri: "file:///ci/project/" },
            },
          ],
          columnKind: "unicodeCodePoints",
          results: [
            {
              ruleId: "example/range",
              level: "warning",
              message: { text: "Unicode range" },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: "emoji.ts", uriBaseId: "ROOT" },
                    region: { startLine: 1, startColumn: 5, endColumn: 6 },
                  },
                },
              ],
            },
            {
              ruleId: "example/snippet",
              level: "warning",
              message: { text: "Unmatched snippet" },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: "emoji.ts", uriBaseId: "ROOT" },
                    region: {
                      startLine: 1,
                      startColumn: 6,
                      endColumn: 7,
                      snippet: { text: "C" },
                    },
                  },
                },
              ],
            },
            {
              ruleId: "example/prior",
              level: "warning",
              baselineState: "absent",
              message: { text: "Baseline finding" },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: "emoji.ts", uriBaseId: "ROOT" },
                    region: { startLine: 1 },
                  },
                },
              ],
            },
            {
              ruleId: "example/link",
              level: "note",
              message: { text: "Symbolic link" },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: "linked.ts", uriBaseId: "ROOT" },
                    region: { startLine: 1 },
                  },
                },
              ],
            },
            {
              ruleId: "example/suppressed",
              level: "error",
              suppressions: [{ kind: "inSource", status: "accepted" }],
              message: { text: "Suppressed finding" },
            },
            {
              ruleId: "example/external",
              level: "error",
              message: { text: "External finding" },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: {
                      uri: "https://example.invalid/elsewhere.ts",
                    },
                    region: { startLine: 1 },
                  },
                },
              ],
            },
          ],
        },
      ],
    }),
  );

  browser = await launchChromium();
  const errors: string[] = [];
  const handlers = {
    ...service.api,
    pluginCatalog: async () => "[]",
    choose: async () => repository,
    setDialogLanguage: () => {},
    flushDraftStorage: () => {},
    reloadRenderer: async () => {},
    terminal: async () => {},
    input: () => {},
    terminalDrained: () => {},
  };
  for (const locale of ["ja", "en"] as const) {
    const label = (ja: string, en: string) => (locale === "ja" ? ja : en);
    const page = await browser.newPage({
      viewport: { width: locale === "ja" ? 1280 : 425, height: 860 },
    });
    page.setDefaultTimeout(8_000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      if (/^https?:/i.test(request.url()))
        errors.push("外部 HTTP 要求が出ました");
    });
    const sourceReads: unknown[][] = [];
    await page.exposeFunction(
      "invoke",
      (method: string, ...args: unknown[]) => {
        if (method === "sarifSource") sourceReads.push(args);
        assert.notEqual(method, "run");
        assert.notEqual(method, "submitPrompt");
        return dispatchDesktopRequest(handlers, method, args);
      },
    );
    await page.addInitScript(
      ({ id, locale }) => {
        localStorage.setItem("grove.locale", locale);
        localStorage.setItem("current", JSON.stringify(id));
        window.grove = { invoke: window.invoke, on: () => () => {} };
      },
      { id: session.id, locale },
    );
    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    const tasksButton = page.getByTestId("run-tasks");
    await tasksButton.click();
    const tasks = page.getByRole("dialog", {
      name: label("ビルド・テスト", "Build & test"),
    });
    await tasks
      .getByRole("button", { name: label("SARIF レポート", "SARIF report") })
      .press("Enter");
    const input = tasks.getByRole("textbox", {
      name: label("SARIF のパス", "SARIF path"),
    });
    await input.fill("./analysis.sarif");
    await input.press("Enter");
    await tasks
      .getByText("Unexpected use of ternary expression", { exact: true })
      .first()
      .waitFor();
    await tasks
      .getByText(
        label(
          "解析時の版は未確認です。",
          "The analysis revision is unverified.",
        ),
      )
      .waitFor();
    assert.equal(sourceReads.length, 0);

    const ruleFilter = tasks.getByRole("textbox", {
      name: label("ルール", "Rule"),
      exact: true,
    });
    const pathFilter = tasks.getByRole("textbox", {
      name: label("ファイルのパス", "File path"),
      exact: true,
    });
    const severityFilter = tasks.getByRole("combobox", {
      name: label("深刻度", "Severity"),
      exact: true,
    });
    const checkpoint = tasks.getByRole("combobox", {
      name: label(
        "または解析時のチェックポイント",
        "Or the analysis checkpoint",
      ),
    });
    for (const control of [severityFilter, checkpoint]) {
      assert(
        await control.evaluate(
          (select) =>
            select.clientWidth >= (select.parentElement?.clientWidth ?? 0) - 2,
        ),
      );
    }
    await ruleFilter.fill("does-not-match");
    assert.equal(
      await tasks
        .getByText("Unexpected use of ternary expression", { exact: true })
        .count(),
      0,
    );
    await ruleFilter.fill("no-ternary");
    await pathFilter.fill("CoverageFileEntry");
    await severityFilter.selectOption("error");
    const revisionInput = tasks.getByRole("textbox", {
      name: label("既知の解析コミット ID", "Known analysis commit ID"),
    });
    await revisionInput.fill(revision);
    await revisionInput.press("Enter");
    await tasks
      .getByRole("button", {
        name: label(`${sourcePath}:16:18 を開く`, `Open ${sourcePath}:16:18`),
        exact: true,
      })
      .press("Enter");
    const editor = tasks.getByRole("region", {
      name: label("解析ソース", "Analysis source"),
    });
    await editor
      .getByText(label("利用者が指定した版", "User-specified revision"), {
        exact: true,
      })
      .waitFor();
    await editor
      .locator(".view-lines .view-line")
      .filter({ hasText: /const\s+jacoco\s*=/ })
      .first()
      .waitFor();
    assert.equal(await editor.getByText("解析後の作業ツリー").count(), 0);
    assert.deepEqual(sourceReads, [
      [session.id, sourcePath, { kind: "supplied", revision }],
    ]);
    if (screenshots) {
      mkdirSync(screenshots, { recursive: true });
      await editor.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: join(screenshots, `sarif-${locale}-specified.png`),
      });
    }

    await revisionInput.fill("1".repeat(revision.length));
    await revisionInput.press("Enter");
    await tasks
      .getByRole("button", {
        name: label(`${sourcePath}:16:18 を開く`, `Open ${sourcePath}:16:18`),
        exact: true,
      })
      .press("Enter");
    await editor
      .getByRole("alert")
      .filter({
        hasText: label("確認できるコミット ID", "verified in this repository"),
      })
      .waitFor();
    assert.equal(await editor.locator(".monaco-editor").count(), 0);
    await tasks
      .getByText("Unexpected use of ternary expression", { exact: true })
      .first()
      .waitFor();

    await input.fill("recorded.sarif");
    await input.press("Enter");
    await tasks.getByText("External finding", { exact: true }).waitFor();
    assert.equal(await tasks.getByRole("link").count(), 0);
    const suppressed = tasks
      .getByRole("listitem")
      .filter({ hasText: "Suppressed finding" });
    await suppressed
      .getByText(label("抑制済み", "Suppressed"), { exact: true })
      .waitFor();
    assert.equal(await suppressed.locator(".text-red-300").count(), 0);
    if (screenshots) {
      await suppressed.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: join(screenshots, `sarif-${locale}-suppressed.png`),
      });
    }

    await severityFilter.selectOption("warning");
    assert.equal(
      await tasks.getByText("External finding", { exact: true }).count(),
      0,
    );
    await tasks
      .getByRole("button", {
        name: label("emoji.ts:1:5 を開く", "Open emoji.ts:1:5"),
        exact: true,
      })
      .press("Enter");
    await editor
      .getByText(
        label("レポートに記録された版", "Revision recorded in the report"),
        { exact: true },
      )
      .waitFor();
    await editor.locator(".monaco-editor .selected-text").first().waitFor();
    if (screenshots) {
      await editor.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: join(screenshots, `sarif-${locale}-recorded.png`),
      });
    }
    await tasks
      .getByRole("button", {
        name: label("emoji.ts:1:6 を開く", "Open emoji.ts:1:6"),
        exact: true,
      })
      .press("Enter");
    await editor
      .getByRole("alert")
      .filter({
        hasText: label("本文と照合できません", "could not be matched"),
      })
      .waitFor();
    assert.equal(await editor.locator(".monaco-editor").count(), 0);
    assert.equal(
      await tasks.getByText("Baseline finding", { exact: true }).count(),
      0,
    );
    await tasks
      .getByRole("button", {
        name: new RegExp(label("前回のみの指摘", "Baseline only")),
      })
      .press("Enter");
    await tasks.getByText("Baseline finding", { exact: true }).waitFor();
    assert.equal(
      await tasks
        .getByRole("button", { name: /^Open emoji|^emoji.*開く/ })
        .count(),
      0,
    );
    await tasks
      .getByRole("button", {
        name: label("今回の指摘", "Current findings"),
        exact: true,
      })
      .press("Enter");
    await severityFilter.selectOption("note");
    await tasks
      .getByRole("button", {
        name: label("linked.ts:1 を開く", "Open linked.ts:1"),
        exact: true,
      })
      .press("Enter");
    await tasks
      .getByRole("alert")
      .filter({ hasText: label("シンボリックリンク", "symbolic link") })
      .waitFor();
    assert.equal(await editor.locator(".monaco-editor").count(), 0);
    assert(
      await tasks
        .locator(".run-tasks")
        .evaluate((panel) => panel.scrollWidth <= panel.clientWidth),
    );
    await page.keyboard.press("Escape");
    await tasks.waitFor({ state: "hidden" });
    assert.equal(
      await tasksButton.evaluate((button) => document.activeElement === button),
      true,
    );
    await page.close();
  }
  assert.deepEqual(errors, []);
  assert.equal(
    readFileSync(join(session.cwd, sourcePath), "utf8"),
    currentSource,
  );
  assert.equal(readFileSync(join(repository, sourcePath), "utf8"), source);
  assert.equal(git(session.cwd, "rev-parse", "HEAD"), revision);
} finally {
  await browser?.close();
  await service.shutdown();
  service.store.db.close();
  rmSync(scratch, { recursive: true, force: true });
}
