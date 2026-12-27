import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const source = "pricing.ts";
const originalSource = "old-pricing.ts";
const vitestProject = process.env.GROVE_LCOV_VITEST_PROJECT;
const unchangedTail =
  "// This tail keeps the file recognizable after a rename.\n".repeat(8);
const initial = "export const unchanged = 42;\n" + unchangedTail;
const changed =
  `export const unchanged = 42;
export type Amount = number;
export function price(value: Amount) {
  if (value > 0) {
    return value + 1;
  }
  return 0;
}
` + unchangedTail;
const storedReport = "SF:pricing.ts\nDA:7,1\nend_of_record\n";
const fixtureReport = [
  "SF:old-pricing.ts",
  "DA:2,1",
  "end_of_record",
  "SF:/different-worktree/pricing.ts",
  "DA:7,1",
  "end_of_record",
  "SF:pricing.ts",
  "DA:1,1",
  "DA:3,1",
  "DA:7,0",
  "end_of_record",
].join("\n");

type FixtureRun =
  | "reported"
  | "missingReport"
  | "editedSource"
  | "replacedBlob"
  | "unsupported";

function installCoverageFixture(cwd: string, run: FixtureRun) {
  const modules = join(cwd, "node_modules");
  const vitest = join(modules, "vitest");
  const provider = join(modules, "@vitest", "coverage-v8");
  mkdirSync(vitest, { recursive: true });
  mkdirSync(provider, { recursive: true });
  const version = run === "unsupported" ? "4.0.18" : "5.1.2";
  writeFileSync(
    join(vitest, "package.json"),
    JSON.stringify({ name: "vitest", version }),
  );
  writeFileSync(
    join(provider, "package.json"),
    JSON.stringify({ name: "@vitest/coverage-v8", version }),
  );
  writeFileSync(
    join(vitest, "vitest.mjs"),
    `import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const run = ${JSON.stringify(run)};
if (!process.argv.includes("--update=none")) process.exit(1);
if (run === "editedSource") {
  const filename = join(process.cwd(), ${JSON.stringify(source)});
  const before = readFileSync(filename);
  writeFileSync(filename, ${JSON.stringify("\n")});
  writeFileSync(filename, before);
}
if (run !== "missingReport") {
  const directory = process.argv[process.argv.indexOf("--coverage.reportsDirectory") + 1];
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "lcov.info"), ${JSON.stringify(fixtureReport)});
}
`,
  );
}

async function fixture(
  language: "ja" | "en",
  runner: "none" | "real" | "snapshot" | FixtureRun,
  visit: (fixture: { page: Page; cwd: string }) => Promise<void>,
) {
  const scratch = mkdtempSync(join(tmpdir(), "grove-review-coverage-"));
  const previous = process.env.ADE_WORKTREES;
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  try {
    const repo = join(scratch, "repo");
    mkdirSync(repo);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    writeFileSync(join(repo, ".gitattributes"), "*.ts text eol=crlf\n");
    writeFileSync(join(repo, ".gitignore"), "node_modules/\ncoverage/\n");
    writeFileSync(
      join(repo, "package.json"),
      JSON.stringify({ type: "module" }),
    );
    writeFileSync(join(repo, originalSource), initial);
    writeFileSync(
      join(repo, "pricing.test.ts"),
      `import { expect, test } from "vitest";
import { price } from "./old-pricing";
test("prices a positive amount", () => expect(price(2)).toBe(3));
`,
    );
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.api.create(repo, "価格計算");
    renameSync(join(session.cwd, originalSource), join(session.cwd, source));
    writeFileSync(join(session.cwd, source), changed.replaceAll("\n", "\r\n"));
    const testPath = join(session.cwd, "pricing.test.ts");
    writeFileSync(
      testPath,
      readFileSync(testPath, "utf8").replace("./old-pricing", "./pricing"),
    );
    const { rev } = await service.api.inspect(session.id);
    assert(
      (await service.api.changes(session.id, session.base, rev)).some(
        ({ oldPath, path }) => oldPath === originalSource && path === source,
      ),
    );
    mkdirSync(join(session.cwd, "coverage"));
    writeFileSync(join(session.cwd, "coverage/lcov.info"), storedReport);
    if (runner !== "real" && runner !== "snapshot" && runner !== "none")
      installCoverageFixture(session.cwd, runner);
    if ((runner === "real" || runner === "snapshot") && vitestProject) {
      cpSync(
        resolve(vitestProject, "node_modules"),
        join(session.cwd, "node_modules"),
        { recursive: true, verbatimSymlinks: true },
      );
    }
    if (runner === "snapshot") {
      writeFileSync(
        testPath,
        `import { writeFileSync } from "node:fs";
import { expect, test } from "vitest";
import { price } from "./pricing";
test("takes a snapshot", () => {
  writeFileSync("coverage/snapshot-attempted", "ran");
  expect(price(2)).toMatchSnapshot();
});
`,
      );
    }
    if (runner === "replacedBlob") {
      const original = git("rev-parse", `${rev}:${source}`).toString().trim();
      const replacement = execFileSync(
        "git",
        ["hash-object", "-w", "--stdin"],
        {
          cwd: repo,
          input: "// Replacement only\n" + changed,
        },
      )
        .toString()
        .trim();
      git("replace", original, replacement);
    }
    if (runner === "real" && language === "ja") {
      const other = await service.api.create(repo, "別の作業先");
      writeFileSync(join(other.cwd, source), changed);
    }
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
        viewport: { width: language === "ja" ? 1360 : 710, height: 820 },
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
          localStorage.setItem("editing", "false");
          window.grove = {
            invoke: (method, ...args) => window.invoke(method, ...args),
            on: () => () => {},
          };
        },
        { locale: language, current: session.id, selected: source },
      );
      await page.goto(new URL("../dist/index.html", import.meta.url).href);
      await visit({ page, cwd: session.cwd });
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
}

test("比較を開いた後に作業ツリーを変更すると、古い版の追加行を計測しない", async () => {
  await fixture("ja", "none", async ({ page, cwd }) => {
    await page
      .getByRole("button", { name: "追加行のカバレッジ", exact: true })
      .click();
    writeFileSync(join(cwd, source), `\n${changed}`);
    const panel = page.getByRole("region", { name: "追加行のカバレッジ" });
    await panel.getByRole("button", { name: "Vitest で計測する" }).click();
    await panel
      .getByRole("alert")
      .getByText(/表示中の版と作業ツリーの一致を確認できません/)
      .waitFor();
  });
});

test("改名後のファイルの追加行だけに、実行済み、未実行、未記録を表示する", async () => {
  await fixture("ja", "reported", async ({ page, cwd }) => {
    await page
      .getByRole("button", { name: "追加行のカバレッジ", exact: true })
      .click();
    const panel = page.getByRole("region", { name: "追加行のカバレッジ" });
    await panel.getByRole("button", { name: "Vitest で計測する" }).click();
    await panel.getByText("実行済みの追加行 3", { exact: true }).waitFor();
    await panel.getByText("未実行の追加行 7", { exact: true }).waitFor();
    await panel
      .getByText("未記録の追加行 2, 4–6, 8", { exact: true })
      .waitFor();
    await page
      .locator(".monaco-editor .grove-coverage-uncovered")
      .first()
      .waitFor({ state: "attached" });
    assert.equal(
      readFileSync(join(cwd, "coverage/lcov.info"), "utf8"),
      storedReport,
    );
  });
});

for (const { runner, title, message } of [
  {
    runner: "missingReport",
    title: "今回のレポートがなければ、前回の実行結果を表示しない",
    message: /今回の LCOV レポートを読み込めませんでした/,
  },
  {
    runner: "editedSource",
    title: "計測中に対象ファイルを編集して元に戻しても、結果を表示しない",
    message: /表示中の版と作業ツリーの一致を確認できません/,
  },
  {
    runner: "replacedBlob",
    title: "Git が別の本文を表示している場合、ファイルを計測しない",
    message: /表示中の版と作業ツリーの一致を確認できません/,
  },
  {
    runner: "unsupported",
    title: "対応外の版の Vitest を起動せず、対応版を示す",
    message: /Vitest 4\.1 以降の 4\.x または 5\.x/,
  },
] as const) {
  test(title, async () => {
    await fixture("ja", runner, async ({ page }) => {
      await page
        .getByRole("button", { name: "追加行のカバレッジ", exact: true })
        .click();
      if (runner === "replacedBlob") {
        await page
          .locator(".view-line")
          .filter({ hasText: "Replacement only" })
          .first()
          .waitFor();
      }
      const panel = page.getByRole("region", { name: "追加行のカバレッジ" });
      await panel.getByRole("button", { name: "Vitest で計測する" }).click();
      await panel.getByRole("alert").getByText(message).waitFor();
      assert.equal(
        await page.locator(".monaco-editor .grove-coverage-uncovered").count(),
        0,
      );
    });
  });
}

for (const language of ["ja", "en"] as const) {
  const ja = language === "ja";
  test(
    `Vitest がソースマップで戻した TypeScript の追加行をレビューで確認できる (${language})`,
    {
      skip: vitestProject
        ? false
        : "GROVE_LCOV_VITEST_PROJECT に Vitest と V8 provider を導入したディレクトリを指定してください。",
    },
    async () => {
      await fixture(language, "real", async ({ page }) => {
        const title = ja ? "追加行のカバレッジ" : "Coverage of added lines";
        await page.getByRole("button", { name: title, exact: true }).click();
        const panel = page.getByRole("region", { name: title });
        await panel
          .getByRole("button", {
            name: ja ? "Vitest で計測する" : "Run with Vitest",
          })
          .click();
        await panel
          .getByText(ja ? "未実行の追加行 7" : "Uncovered added lines: 7", {
            exact: true,
          })
          .waitFor();
        await panel
          .getByText(ja ? /未記録の追加行 .*2/ : /Unrecorded added lines: .*2/)
          .waitFor();
        await page
          .locator(".monaco-editor .grove-coverage-covered")
          .first()
          .waitFor({ state: "attached" });
        await page
          .locator(".monaco-editor .grove-coverage-uncovered")
          .first()
          .waitFor({ state: "attached" });
        const screenshots = process.env.GROVE_REVIEW_COVERAGE_SCREENSHOTS;
        if (screenshots) {
          mkdirSync(screenshots, { recursive: true });
          await page.screenshot({
            path: join(screenshots, `review-coverage-${language}.png`),
          });
        }
        if (ja) {
          await page.getByRole("button", { name: /別の作業先/ }).click();
          await page.getByRole("button", { name: title, exact: true }).click();
          await panel
            .getByRole("button", { name: "Vitest で計測する" })
            .click();
          await panel
            .getByRole("alert")
            .getByText(/node_modules に導入してください/)
            .waitFor();
          assert.equal(
            await page
              .locator(".monaco-editor .grove-coverage-uncovered")
              .count(),
            0,
          );
        }
      });
    },
  );
}

test(
  "実 Vitest の未登録 snapshot は計測時に作成されない",
  {
    skip: vitestProject
      ? false
      : "GROVE_LCOV_VITEST_PROJECT に Vitest と V8 provider を導入したディレクトリを指定してください。",
  },
  async () => {
    await fixture("ja", "snapshot", async ({ page, cwd }) => {
      const title = "追加行のカバレッジ";
      await page.getByRole("button", { name: title, exact: true }).click();
      const panel = page.getByRole("region", { name: title });
      await panel.getByRole("button", { name: "Vitest で計測する" }).click();
      await panel
        .getByRole("alert")
        .getByText(/Vitest の実行に失敗しました/)
        .waitFor();
      assert.equal(
        readFileSync(join(cwd, "coverage/snapshot-attempted"), "utf8"),
        "ran",
      );
      assert.equal(existsSync(join(cwd, "__snapshots__")), false);
    });
  },
);
