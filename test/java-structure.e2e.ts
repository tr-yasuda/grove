import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const compilerAvailable = jdkCompilerAvailable();
const compilerRequired =
  "PATH 上の java で JDK 17 以降の jdk.compiler を利用できません。";
const file = "Invoices.java";
const secondFile = "Payments.java";
const source = [
  "class Invoices {",
  "",
  "  void update(int total) {}",
  "  @Deprecated int recent = 0, settled;",
  "  record Invoice(int total) {",
  "    Invoice { if (total < 0) throw new IllegalArgumentException(); }",
  "  }",
  "}",
  "",
].join("\r\n");

test(
  "未保存の Java 宣言を構造ツリーで選び、注釈の先頭へ移動する",
  {
    skip:
      !compilerAvailable && process.env.GITHUB_ACTIONS !== "true"
        ? compilerRequired
        : false,
    timeout: 65_000,
  },
  async () => {
    assert(compilerAvailable, compilerRequired);
    const scratch = await mkdtemp(join(tmpdir(), "grove-java-structure-"));
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "profile.sqlite"), () => {});
    const browser = await launchChromium();
    const heldReplies: ReturnType<typeof deferred<void>>[] = [];
    try {
      const repo = join(scratch, "repo");
      await mkdir(repo);
      await writeFile(join(repo, file), source);
      await writeFile(
        join(repo, secondFile),
        "class Payments { int received; }\n",
      );
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repo });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      const session = await service.api.create(repo, "Java の構造を確認する");

      for (const locale of ["ja", "en"]) {
        const ja = locale === "ja";
        const text = (japanese: string, english: string) =>
          ja ? japanese : english;
        const label = text("構造ツリー", "Structure tree");
        const page = await browser.newPage({
          viewport: ja
            ? { width: 1550, height: 880 }
            : { width: 1200, height: 860 },
        });
        page.setDefaultTimeout(10_000);
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        const requests: { body: string; fileName: string }[] = [];
        const heldReply = deferred<void>();
        heldReplies.push(heldReply);
        let holdNext = false;
        await page.exposeFunction(
          "invoke",
          async (key: string, ...args: unknown[]) => {
            const shouldHold = key === "javaFileStructure" && holdNext;
            if (key === "javaFileStructure") {
              const [, body, fileName] = args;
              assert(typeof body === "string" && typeof fileName === "string");
              requests.push({ body, fileName });
              holdNext = false;
            }
            const result = await dispatchDesktopRequest(
              {
                ...service.api,
                choose: async () => undefined,
                flushDraftStorage: () => {},
                reloadRenderer: async () => {},
                setDialogLanguage: () => {},
                pluginCatalog: async () => "",
                terminal: async () => {},
                input: () => {},
                terminalDrained: () => {},
              },
              key,
              args,
            );
            if (shouldHold) {
              await page.evaluate(() => {
                document.documentElement.dataset.heldJavaStructure = "true";
              });
              await heldReply.promise;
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
            let request = 0;
            window.grove = {
              async invoke(key, ...args) {
                const isHeld = key === "javaFileStructure" && ++request === 2;
                const result = await window.invoke(key, ...args);
                if (isHeld)
                  requestAnimationFrame(() => {
                    document.documentElement.dataset.oldJavaStructureDelivered =
                      "true";
                  });
                return result;
              },
              on: () => () => {},
            };
          },
          { id: session.id, path: file, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const editor = page.locator('.gc-file-host[aria-busy="false"]');
        const lines = editor.locator(".view-line");
        await lines.nth(1).click();
        await page.keyboard.insertText(
          "  /* 🧾 */ @Deprecated void update() {}",
        );
        const typed = lines.filter({ hasText: "🧾" });
        await typed.waitFor();
        assert.equal(requests.length, 0);
        const toggle = page.getByRole("button", { name: label, exact: true });
        await toggle.click();
        const panel = page.getByRole("region", { name: label, exact: true });
        const annotated = panel.getByRole("treeitem", {
          name: "update 2:12",
          exact: true,
        });
        await annotated.waitFor();
        assert.equal(requests[0]?.fileName, file);
        assert.match(
          requests[0]?.body ?? "",
          /\/\* 🧾 \*\/ @Deprecated void update\(\)/,
        );
        assert.equal(await annotated.getAttribute("aria-level"), "2");
        assert.equal(
          await panel
            .getByRole("treeitem", { name: "update 3:3", exact: true })
            .count(),
          1,
        );
        assert.equal(
          await panel
            .getByRole("treeitem", { name: "Invoice", exact: true })
            .count(),
          2,
        );
        await toggle.click();
        await toggle.click();
        await annotated.waitFor();
        assert.equal(requests.length, 1);

        const grouped = panel.getByRole("treeitem", {
          name: "recent, settled",
          exact: true,
        });
        await grouped.click();
        assert.equal(await grouped.getAttribute("aria-current"), "location");

        const filter = panel.getByRole("searchbox");
        await filter.fill("update");
        await filter.press("ArrowDown");
        const tree = panel.getByRole("tree");
        await tree.press("Home");
        await tree.press("ArrowDown");
        const activeBefore = await tree.getAttribute("aria-activedescendant");
        assert.equal(activeBefore, await annotated.getAttribute("id"));
        await tree.press("Enter");
        const screenshot = process.env.GROVE_JAVA_STRUCTURE_SCREENSHOTS;
        if (screenshot) {
          await page.screenshot({ path: `${screenshot}-${locale}.png` });
        }
        holdNext = ja;
        await page.keyboard.insertText("/*checked*/");
        await typed.filter({ hasText: "/*checked*/@Deprecated" }).waitFor();
        assert.equal(await readFile(join(session.cwd, file), "utf8"), source);

        if (ja) {
          await page.waitForFunction(
            () => document.documentElement.dataset.heldJavaStructure === "true",
          );
          page.once("dialog", (dialog) => dialog.accept());
          await page.getByTitle(secondFile, { exact: true }).click();
          await lines.filter({ hasText: "class Payments" }).waitFor();
          assert.equal(await panel.count(), 0);
          assert.equal(requests.length, 2);
          await toggle.click();
          const payment = panel.getByRole("treeitem", {
            name: "received",
            exact: true,
          });
          await payment.waitFor();
          heldReply.resolve();
          await page.waitForFunction(
            () =>
              document.documentElement.dataset.oldJavaStructureDelivered ===
              "true",
          );
          await payment.click();
          await page.keyboard.insertText("/*selected*/");
          await lines.filter({ hasText: "/*selected*/int received" }).waitFor();
          assert.deepEqual(
            requests.slice(0, 3).map(({ fileName }) => fileName),
            [file, file, secondFile],
          );
        }
        assert.deepEqual(errors, []);
        await page.close();
      }
    } finally {
      for (const reply of heldReplies) reply.resolve();
      await browser.close();
      await service.shutdown();
      service.store.db.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
