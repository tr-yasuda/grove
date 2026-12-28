import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = mkdtempSync(join(tmpdir(), "grove-audit-browser-"));
const repository = join(scratch, "repository");
const fixture = readFileSync(
  new URL("./fixtures/pnpm-audit.json", import.meta.url),
  "utf8",
);
const clean = readFileSync(
  new URL("./fixtures/pnpm-audit-clean.json", import.meta.url),
  "utf8",
);
const apiError = readFileSync(
  new URL("./fixtures/pnpm-audit-error.json", import.meta.url),
  "utf8",
);
process.env.ADE_WORKTREES = join(scratch, "trees");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
let browser: Browser | undefined;
const screenshots = process.env.GROVE_PNPM_AUDIT_SCREENSHOTS;
const longPackageName = "package-" + "x".repeat(142);
const longReport = fixture
  .replaceAll("grove-audit-leaf", longPackageName)
  .replace("apps__api>", "apps__billing[api]>");
const pagingSample = JSON.parse(fixture);
const pagedReport = JSON.stringify({
  ...pagingSample,
  advisories: Object.fromEntries(
    Array.from({ length: 21 }, (_, index) => [
      String(index),
      {
        ...pagingSample.advisories["1001"],
        module_name: `paged-package-${index}`,
        findings: [
          {
            version: "1.1.0",
            paths: Array.from(
              { length: 21 },
              (_, pathIndex) => `.>parent-${pathIndex}>paged-package-${index}`,
            ),
          },
        ],
      },
    ]),
  ),
});

try {
  browser = await launchChromium();
  mkdirSync(repository);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  writeFileSync(join(repository, "README.md"), "pnpm audit fixture\n");
  writeFileSync(
    join(repository, ".gitignore"),
    "/audit.json\n/api-error.json\n/linked.json\n",
  );
  git("add", "README.md", ".gitignore");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repository, "pnpm 監査結果");
  const path = join(session.cwd, "audit.json");
  const outside = join(scratch, "outside.json");
  writeFileSync(outside, fixture);
  symlinkSync(outside, join(session.cwd, "linked.json"));
  writeFileSync(join(session.cwd, "api-error.json"), apiError);
  const errors: string[] = [];
  const reads: unknown[][] = [];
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
    const ja = locale === "ja";
    writeFileSync(path, fixture);
    const page = await browser.newPage({
      viewport: { width: ja ? 1280 : 425, height: 830 },
    });
    page.setDefaultTimeout(5_000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      if (/^https?:/i.test(request.url()))
        errors.push("Unexpected HTTP request");
    });
    await page.exposeFunction(
      "invoke",
      (method: string, ...args: unknown[]) => {
        assert.notEqual(method, "run");
        assert.notEqual(method, "submitPrompt");
        if (method === "read") reads.push(args);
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
    await page.getByTestId("run-tasks").click();
    const tasks = page.getByRole("dialog", {
      name: ja ? "ビルド・テスト" : "Build & test",
    });
    const report = tasks.getByRole("button", {
      name: ja ? "pnpm 監査レポート" : "pnpm audit report",
    });
    await report.press("Enter");
    const input = tasks.getByRole("textbox", {
      name: ja ? "監査レポートのパス" : "Audit report path",
    });
    await input.fill("./audit.json");
    await input.press("Enter");
    await tasks
      .getByText(
        ja ? /監査時の作業ツリー/ : /worktree and revision used for the audit/,
      )
      .waitFor();
    const leaf = tasks.getByText("grove-audit-leaf", { exact: true });
    await leaf.waitFor();
    await leaf.click();
    const advisory = tasks.getByRole("button", { name: /grove-audit-leaf/ });
    assert(
      await advisory.evaluate((node) => node.scrollWidth <= node.clientWidth),
    );
    await tasks.getByText("1.1.0", { exact: true }).waitFor();
    await tasks.getByText(">=1.2.0", { exact: true }).waitFor();
    await tasks.getByText(/grove-audit-parent.*grove-audit-leaf/).waitFor();
    assert.equal(await tasks.getByRole("link").count(), 0);
    assert.equal(readFileSync(path, "utf8"), fixture);
    assert(
      await tasks
        .locator(".run-tasks")
        .evaluate((node) => node.scrollWidth <= node.clientWidth),
    );
    if (screenshots) {
      mkdirSync(screenshots, { recursive: true });
      await page.screenshot({
        path: join(screenshots, `pnpm-audit-${locale}.png`),
      });
    }

    const reload = tasks.getByRole("button", {
      name: ja ? "監査レポートを再読み込み" : "Reload audit report",
    });
    if (!ja) {
      writeFileSync(path, longReport);
      await reload.click();
      const longAdvisory = tasks.getByRole("button", {
        name: new RegExp(longPackageName),
      });
      await longAdvisory.press("Enter");
      await tasks
        .getByText(`apps__billing[api] › ${longPackageName}`)
        .waitFor();
      assert(
        await longAdvisory.evaluate(
          (node) => node.scrollWidth <= node.clientWidth,
        ),
      );
      assert(
        await tasks
          .locator(".run-tasks")
          .evaluate((node) => node.scrollWidth <= node.clientWidth),
      );
      if (screenshots) {
        await page.screenshot({
          path: join(screenshots, "pnpm-audit-en-long.png"),
        });
      }

      writeFileSync(path, pagedReport);
      await reload.click();
      await tasks
        .getByRole("button", { name: "Next advisory page" })
        .press("Enter");
      const nextAdvisory = tasks.getByRole("button", {
        name: /paged-package-20/,
      });
      assert(
        await nextAdvisory.evaluate(
          (button) => button === document.activeElement,
        ),
      );
      await page.keyboard.press("Enter");
      await tasks
        .getByRole("button", { name: "Next path page" })
        .press("Enter");
      await tasks.getByText(/parent-20.*paged-package-20/).waitFor();
      assert.match(
        (await page.locator(":focus").textContent()) ?? "",
        /Detected version.*1\.1\.0/,
      );
    }

    writeFileSync(path, clean);
    await reload.click();
    await tasks
      .getByText(
        ja
          ? "レポートに記録された指摘は0件です。"
          : "This report contains no advisories.",
      )
      .waitFor();
    assert.equal(await leaf.count(), 0);
    await input.fill("linked.json");
    await input.press("Enter");
    const error = tasks.getByRole("alert");
    await error.waitFor();
    assert.equal(await leaf.count(), 0);
    await input.fill("api-error.json");
    await input.press("Enter");
    await error
      .filter({
        hasText: ja
          ? /pnpm を実行した端末でエラー/
          : /Check the terminal where you ran pnpm/,
      })
      .waitFor();
    assert.doesNotMatch((await error.textContent()) ?? "", /http|ERR_PNPM/);
    await page.keyboard.press("Escape");
    await tasks.waitFor({ state: "hidden" });
    assert.equal(
      await page
        .getByTestId("run-tasks")
        .evaluate((button) => button === document.activeElement),
      true,
    );
    await page.close();
  }

  assert.deepEqual(reads, [
    [session.id, "audit.json"],
    [session.id, "audit.json"],
    [session.id, "linked.json"],
    [session.id, "api-error.json"],
    [session.id, "audit.json"],
    [session.id, "audit.json"],
    [session.id, "audit.json"],
    [session.id, "audit.json"],
    [session.id, "linked.json"],
    [session.id, "api-error.json"],
  ]);
  assert.deepEqual(errors, []);
} finally {
  try {
    await service.shutdown();
    service.store.db.close();
  } finally {
    await browser?.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}
