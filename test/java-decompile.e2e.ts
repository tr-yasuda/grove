import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const tool = process.env.GROVE_TEST_VINEFLOWER_JAR;

test(
  "実 Chromium で JAR の選択、Java 表示、バイトコードへの切り替えを操作する",
  {
    skip: tool ? false : "GROVE_TEST_VINEFLOWER_JAR が必要です。",
  },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "grove-java-decompile-browser-"));
    const repo = join(root, "repo");
    process.env.ADE_WORKTREES = join(root, "trees");
    process.env.GROVE_VINEFLOWER_JAR = tool ?? "";
    const service = new Service(join(root, "profile.sqlite"), () => {});
    const archive = "library.jar";
    const source = join(root, "Sample.java");
    const compiled = join(root, "compiled");
    const staged = join(root, "release");
    const marker = join(root, "initialized");
    const screenshots = process.env.GROVE_DECOMPILE_SCREENSHOTS;
    const pageErrors: string[] = [];

    try {
      mkdirSync(repo);
      writeFileSync(
        source,
        "public class Sample { public int value(){ return 17; } }",
      );
      execFileSync("javac", [
        "--release",
        "17",
        "-proc:none",
        "-d",
        compiled,
        source,
      ]);
      writeFileSync(
        source,
        `public class Sample {
      static { try { java.nio.file.Files.createFile(java.nio.file.Path.of(${JSON.stringify(marker)})); }
      catch (java.io.IOException e) { throw new java.io.UncheckedIOException(e); } }
      public int value(){ return 21; }
      class Nested { int child(){ return 7; } }
    }`,
      );
      execFileSync("javac", [
        "--release",
        "17",
        "-proc:none",
        "-d",
        staged,
        source,
      ]);
      execFileSync("jar", [
        "--create",
        "--file",
        join(repo, archive),
        "-C",
        compiled,
        ".",
        "--release",
        "21",
        "-C",
        staged,
        ".",
      ]);
      writeFileSync(
        join(repo, "Sample.class"),
        readFileSync(join(compiled, "Sample.class")),
      );
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repo });
      git("init", "-q");
      git("add", "-f", archive, "Sample.class");
      git(...testGitIdentity, "commit", "-qm", "Java binaries");
      const session = await service.api.create(repo, "クラスを調べる");
      const browser = await launchChromium();

      async function open(page: Page, locale: "ja" | "en") {
        page.setDefaultTimeout(35_000);
        page.on("pageerror", (error) => pageErrors.push(error.message));
        await page.exposeFunction(
          "backend",
          (method: string, ...args: unknown[]) =>
            dispatchDesktopRequest(
              {
                ...service.api,
                choose: async () => undefined,
                pluginCatalog: async () => "",
                flushDraftStorage: () => {},
                reloadRenderer: async () => {},
                setDialogLanguage: () => {},
                terminal: async () => {},
                input: () => {},
                terminalDrained: () => {},
              },
              method,
              args,
            ),
        );
        await page.addInitScript(
          ({ id, locale }) => {
            localStorage.setItem("current", JSON.stringify(id));
            localStorage.setItem("editing", "true");
            localStorage.setItem("grove.locale", locale);
            window.grove = {
              invoke: (method, ...args) =>
                Reflect.apply(Reflect.get(window, "backend"), window, [
                  method,
                  ...args,
                ]),
              on: () => () => {},
            };
          },
          { id: session.id, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
      }

      try {
        const ja = await browser.newPage({
          viewport: { width: 1440, height: 900 },
        });
        await open(ja, "ja");
        await ja.getByTitle(archive, { exact: true }).click();
        const japanese = ja.getByRole("region", { name: "Java クラスの表示" });
        const entry = japanese.getByRole("combobox", {
          name: "クラスのエントリー",
        });
        await japanese
          .getByRole("searchbox", { name: "エントリーを絞り込む" })
          .fill("Sample.class");
        await entry.selectOption("META-INF/versions/21/Sample.class");
        await japanese.getByText("リリース 21", { exact: true }).waitFor();
        await japanese
          .getByRole("button", { name: "Java を表示" })
          .press("Enter");
        await japanese.getByText(/return 21;/u).waitFor();
        await japanese.getByText(/class Nested\b/u).waitFor();
        assert.equal(await japanese.getByText(/return 17;/u).count(), 0);
        if (screenshots)
          await ja.screenshot({ path: join(screenshots, "decompile-ja.png") });
        await japanese
          .getByRole("button", { name: "バイトコードを表示" })
          .click();
        await japanese.getByText(/bipush\s+21/u).waitFor();
        await ja.getByTitle("Sample.class", { exact: true }).click();
        await japanese.getByText(/bipush\s+17/u).waitFor();
        writeFileSync(
          join(session.cwd, "Sample.class"),
          readFileSync(join(staged, "Sample.class")),
        );
        await japanese.getByRole("button", { name: "Java を表示" }).click();
        await japanese.getByRole("alert").waitFor();
        assert.equal(await japanese.getByText(/return 21;/u).count(), 0);
        await japanese.getByRole("button", { name: "再読み込み" }).click();
        await japanese.getByText(/bipush\s+21/u).waitFor();
        await japanese.getByRole("button", { name: "Java を表示" }).click();
        await japanese.getByText(/return 21;/u).waitFor();
        assert.throws(() => readFileSync(marker), { code: "ENOENT" });
        assert.deepEqual(
          readFileSync(join(session.cwd, archive)),
          readFileSync(join(repo, archive)),
        );

        const en = await browser.newPage({
          viewport: { width: 900, height: 680 },
        });
        await open(en, "en");
        await en.getByTitle(archive, { exact: true }).click();
        const english = en.getByRole("region", { name: "Java class preview" });
        await english
          .getByRole("combobox", { name: "Class entry" })
          .selectOption("Sample.class");
        await english.getByRole("button", { name: "Show Java" }).press("Enter");
        await english.getByText(/return 17;/u).waitFor();
        if (screenshots)
          await en.screenshot({ path: join(screenshots, "decompile-en.png") });
        assert.deepEqual(pageErrors, []);
      } finally {
        await browser.close();
      }
    } finally {
      await service.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
