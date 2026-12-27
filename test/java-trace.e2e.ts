import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { javaEnvironment, javaRuntime } from "../src/modules/java/runTarget.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { javaRunJdkAvailable } from "./fixtures/javaRun.ts";
import { generateJUnitReport, inspectJUnitReport } from "./junit-journey.ts";

const billingRoot = "billing/src/main/java";
const archiveRoot = "archive/src/main/java";
const packageFile = "example/Invoice.java";
const billingFile = billingRoot + "/" + packageFile;
const archiveFile = archiveRoot + "/" + packageFile;
const traceMarker = "synthetic-private-trace-billing";
const source = `package example;
public class Invoice {
  public static void main(String[] args) {
    var invoice = new IllegalStateException(args[0], missingRate());
    invoice.addSuppressed(new Cleanup().close());
    var missingLocation = new UnsupportedOperationException("runtime frames");
    missingLocation.setStackTrace(new StackTraceElement[] {
      new StackTraceElement("runtime.Native", "read", null, -2),
      new StackTraceElement("runtime.External", "load", null, -1)
    });
    invoice.addSuppressed(missingLocation);
    invoice.printStackTrace(System.out);
  }
  static RuntimeException missingRate() {
    return new IllegalArgumentException("missing rate");
  }
  static class Cleanup {
    RuntimeException close() {
      return new IllegalStateException("could not close");
    }
  }
}
`;
const draftText = "請求処理を調べてから送る";

test(
  "実際の Java スタックトレースとテストレポートからコミットのソース行を調べる",
  { skip: javaRunJdkAvailable() ? false : "JDK 17 以降が必要です。" },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-java-trace-"));
    const repository = join(scratch, "repo");
    const profile = join(scratch, "sessions.sqlite");
    const classes = join(scratch, "classes");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(profile, () => {});
    try {
      const git = (cwd: string, ...args: string[]) =>
        execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
      for (const [root, module] of [
        [billingRoot, "billing.core"],
        [archiveRoot, "archive.core"],
      ]) {
        await mkdir(join(repository, root, "example"), { recursive: true });
        await writeFile(
          join(repository, root, "module-info.java"),
          `module ${module} {}\n`,
        );
        await writeFile(join(repository, root, packageFile), source);
      }
      await writeFile(
        join(repository, ".gitignore"),
        "/results.xml\n/junit-results/\n",
      );
      git(repository, "init", "-qb", "main");
      git(repository, "add", ".");
      git(repository, ...testGitIdentity, "commit", "-qm", "Trace source");
      const originalCommit = git(repository, "rev-parse", "HEAD");

      const runtime = javaRuntime();
      assert(runtime);
      const javaOptions = {
        cwd: repository,
        encoding: "utf8",
        env: javaEnvironment(),
      } as const;
      execFileSync(
        join(dirname(runtime.executable), "javac"),
        [
          "--module-version",
          "1.2",
          "-d",
          classes,
          join(repository, billingRoot, "module-info.java"),
          join(repository, billingFile),
        ],
        javaOptions,
      );
      const namedTrace = execFileSync(
        runtime.executable,
        [
          "--module-path",
          classes,
          "-m",
          "billing.core/example.Invoice",
          traceMarker,
        ],
        javaOptions,
      );
      const classpathTrace = execFileSync(
        runtime.executable,
        ["-cp", classes, "example.Invoice", traceMarker],
        javaOptions,
      );
      assert.match(
        namedTrace,
        /billing\.core(?:@1\.2)?\/example\.Invoice\.main\(Invoice\.java:4\)/,
      );
      assert.match(
        namedTrace,
        /example\.Invoice\$Cleanup\.close\(Invoice\.java:19\)/,
      );
      assert.match(
        namedTrace,
        /Caused by: java\.lang\.IllegalArgumentException: missing rate/,
      );
      assert(
        classpathTrace.includes("at example.Invoice.main(Invoice.java:4)"),
      );

      await writeFile(
        join(repository, billingFile),
        "// Shifted in HEAD\n" + source,
      );
      git(repository, "add", ".");
      git(repository, ...testGitIdentity, "commit", "-qm", "Shift source line");
      const head = git(repository, "rev-parse", "HEAD");

      const browser = await launchChromium();
      try {
        const errors: string[] = [];
        const screenshots = process.env.GROVE_JAVA_TRACE_SCREENSHOTS;
        for (const locale of ["ja", "en"] as const) {
          const ja = locale === "ja";
          const label = (japanese: string, english: string) =>
            ja ? japanese : english;
          const session = await service.api.create(
            repository,
            `Java ${locale}`,
          );
          const report = ja
            ? '<testsuite><testcase name="invoice failure"><failure><![CDATA[' +
              classpathTrace +
              "]]></failure></testcase></testsuite>"
            : '<testng-results><suite name="suite"><test name="test"><class name="example.Invoice"><test-method name="invoice failure" status="FAIL"><exception><full-stacktrace><![CDATA[' +
              classpathTrace +
              "]]></full-stacktrace></exception></test-method></class></test></suite></testng-results>";
          await writeFile(join(session.cwd, "results.xml"), report);
          const page = await browser.newPage({
            viewport: { width: ja ? 1440 : 760, height: 900 },
          });
          page.setDefaultTimeout(8_000);
          page.on("pageerror", (error) => errors.push(error.message));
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
          await page.exposeFunction(
            "invoke",
            (operation: string, ...args: unknown[]) =>
              dispatchDesktopRequest(handlers, operation, args),
          );
          await page.addInitScript(
            ({ id, locale }) => {
              localStorage.setItem("grove.locale", locale);
              localStorage.setItem("current", JSON.stringify(id));
              Reflect.set(window, "grove", {
                invoke: Reflect.get(window, "invoke"),
                on: () => () => {},
              });
            },
            { id: session.id, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          const prompt = page.locator("#prompt");
          await prompt.fill(draftText);
          const build = page.getByTestId("run-tasks");
          await build.click();
          const paste = page.getByRole("button", {
            name: label("Java スタックトレース", "Java stack trace"),
            exact: true,
          });
          await paste.click();
          await page
            .getByRole("textbox", {
              name: label("スタックトレースの本文", "Stack trace text"),
            })
            .fill(namedTrace);
          await page
            .getByRole("button", {
              name: label("解析する", "Analyze"),
              exact: true,
            })
            .click();
          const exception = page.getByRole("region", {
            name: label("Java の例外", "Java exception"),
          });
          const commit = exception.getByRole("textbox", {
            name: label("実行時のコミット ID", "Commit ID at execution"),
          });
          assert(
            await commit.evaluate((field) => document.activeElement === field),
          );
          await commit.fill(originalCommit);
          await exception
            .getByText(
              /Suppressed: java\.lang\.IllegalStateException: could not close/,
            )
            .waitFor();
          await exception
            .getByText(
              /Caused by: java\.lang\.IllegalArgumentException: missing rate/,
            )
            .waitFor();
          await exception
            .getByText(/runtime\.Native\.read\(Native Method\)/)
            .waitFor();
          await exception
            .getByText(/runtime\.External\.load\(Unknown Source\)/)
            .waitFor();
          assert.equal(
            await exception
              .getByRole("button", { name: /Native Method|Unknown Source/ })
              .count(),
            0,
          );
          await exception
            .getByRole("button", {
              name: /billing\.core.*Invoice\.main\(Invoice\.java:4\)/,
            })
            .press("Enter");
          const candidates = page.getByRole("region", {
            name: label("ソース候補", "Source candidates"),
          });
          await candidates
            .getByRole("button", { name: billingFile, exact: true })
            .press("Enter");
          assert.equal(
            await candidates.getByRole("button", { name: archiveFile }).count(),
            0,
          );
          const preview = page.getByRole("region", {
            name: label("ソース行", "Source line"),
          });
          await preview.getByText(originalCommit, { exact: true }).waitFor();
          assert.equal(
            (await preview.locator("mark").innerText()).trim(),
            "4     var invoice = new IllegalStateException(args[0], missingRate());",
          );
          assert(
            await preview.evaluate(
              (region) => document.activeElement === region,
            ),
          );
          if (screenshots) {
            await preview.locator("mark").scrollIntoViewIfNeeded();
            await page.screenshot({
              path: join(screenshots, `java-trace-${locale}-commit.png`),
            });
          }

          await paste.click();
          await page
            .getByRole("button", {
              name: label("XML テストレポート", "XML test report"),
            })
            .click();
          await page
            .getByRole("textbox", {
              name: label("XML レポートのパス", "XML report path"),
            })
            .fill("results.xml");
          await page
            .getByRole("button", { name: label("XML を読み込む", "Load XML") })
            .click();
          await page.getByText("invoice failure", { exact: true }).click();
          await page
            .getByRole("button", {
              name: label("Java のソースを調べる", "Find Java source"),
            })
            .press("Enter");
          await exception
            .getByRole("button", {
              name: "example.Invoice.main(Invoice.java:4)",
            })
            .click();
          await candidates.getByText(head, { exact: true }).waitFor();
          await candidates
            .getByRole("button", { name: archiveFile, exact: true })
            .waitFor();
          await candidates
            .getByRole("button", { name: billingFile, exact: true })
            .waitFor();
          await candidates
            .getByText(
              label(
                "検索開始時の HEAD の候補（実行時の版は不明）",
                "Candidates at HEAD when search started (execution version unknown)",
              ),
            )
            .waitFor();
          assert.equal(await preview.count(), 0);
          if (screenshots)
            await page.screenshot({
              path: join(screenshots, `java-trace-${locale}-candidates.png`),
            });

          await writeFile(
            join(session.cwd, billingFile),
            "// Another shift\n// Shifted in HEAD\n" + source,
          );
          git(session.cwd, "add", "--", billingFile);
          git(
            session.cwd,
            ...testGitIdentity,
            "commit",
            "-qm",
            "Move HEAD after lookup",
          );
          const movedHead = git(session.cwd, "rev-parse", "HEAD");
          await candidates
            .getByRole("button", { name: billingFile, exact: true })
            .click();
          assert.equal(
            (await preview.locator("mark").innerText()).trim(),
            "4   public static void main(String[] args) {",
          );
          await preview.getByText(head, { exact: true }).waitFor();
          assert.equal(
            await preview.getByText(movedHead, { exact: true }).count(),
            0,
          );
          const dialog = page.locator(".run-tasks");
          assert(
            await dialog.evaluate(
              (panel) => panel.scrollWidth <= panel.clientWidth + 1,
            ),
          );
          const testRow = page.getByText("invoice failure", { exact: true });
          await testRow.click();
          await exception.waitFor({ state: "detached" });
          await testRow.click();
          await page
            .getByRole("button", {
              name: label("Java のソースを調べる", "Find Java source"),
            })
            .waitFor();
          assert.equal(await exception.count(), 0);
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          assert.equal(await prompt.inputValue(), draftText);
          assert.equal(
            await page.evaluate(
              (marker) =>
                Object.values(localStorage).some((value) =>
                  value.includes(marker),
                ),
              traceMarker,
            ),
            false,
          );
          assert.equal(git(repository, "rev-parse", "HEAD"), head);
          assert.equal(git(repository, "status", "--porcelain"), "");
          assert.equal(git(session.cwd, "rev-parse", "HEAD"), movedHead);
          generateJUnitReport(join(scratch, `junit-${locale}`), session.cwd);
          await inspectJUnitReport(page, locale, session.cwd);
          await page.close();
        }
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
    } finally {
      await service.shutdown();
      service.store.db.close();
      try {
        assert.equal((await readFile(profile)).includes(traceMarker), false);
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    }
  },
);
