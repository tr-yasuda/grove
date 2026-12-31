import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Browser } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const file = "formula.md";
const text = [
  "# 比較 / Compare",
  "",
  String.raw`面積 $A=\pi r^2$、半径 $r=\sqrt{A/\pi}$`,
  "",
  String.raw`$$\frac{-b\pm\sqrt{b^2-4ac}}{2a}$$`,
  "",
  "価格は $5 と $10。例は `$x$`。",
  "",
  String.raw`集合 $\mathbb{R}$、未対応 $\unknown$、有効 $x_1$。`,
].join("\n");

void test("数式と金額、コード例を区別し、未保存の編集と Undo に追従する", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-math-"));
  const repository = join(scratch, "repository");
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  let browser: Browser | undefined;
  try {
    await mkdir(repository);
    await writeFile(join(repository, file), text);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", file);
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.api.create(repository, "数式を確認する");
    browser = await launchChromium();
    for (const locale of ["en", "ja"]) {
      const page = await browser.newPage({
        viewport: { width: locale === "ja" ? 1280 : 470, height: 820 },
      });
      page.setDefaultTimeout(5_000);
      const errors: string[] = [];
      const requests: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route(/^https?:/, async (route) => {
        requests.push(route.request().url());
        await route.abort();
      });
      await page.exposeFunction(
        "invoke",
        (method: string, ...args: unknown[]) => {
          assert(Object.hasOwn(service.api, method), method);
          const action: unknown = Reflect.get(service.api, method);
          assert(typeof action === "function");
          return Reflect.apply(action, service.api, args);
        },
      );
      await page.addInitScript(
        ({ id, file, locale }) => {
          if (window !== window.top) return;
          localStorage.setItem("grove.locale", locale);
          localStorage.setItem("current", JSON.stringify(id));
          localStorage.setItem("editing", "true");
          localStorage.setItem("selected", JSON.stringify(file));
          window.grove = { invoke: window.invoke, on: () => () => {} };
        },
        { id: session.id, file, locale },
      );
      await page.goto(new URL("../dist/index.html", import.meta.url).href);
      await page
        .getByRole("button", {
          name: locale === "ja" ? "プレビュー" : "Preview",
          exact: true,
        })
        .press("Enter");
      const preview = page.getByRole("region", {
        name: locale === "ja" ? "Markdown プレビュー" : "Markdown preview",
        exact: true,
      });
      const fraction = preview.locator("mfrac");
      await fraction.waitFor();
      assert.equal(await fraction.locator("msqrt").count(), 1);
      assert.equal(await preview.locator("msqrt").count(), 2);
      assert.equal(await preview.locator("math").count(), 4);
      assert.equal(await preview.locator("math[display=block]").count(), 1);
      assert.equal(await preview.locator("code").innerText(), "$x$");
      assert((await preview.innerText()).includes("$\\mathbb{R}$"));
      assert((await preview.innerText()).includes("$5 と $10"));
      assert((await preview.innerText()).includes("$\\unknown$"));
      const screenshots = process.env.GROVE_MATH_SCREENSHOTS;
      if (screenshots)
        await page.screenshot({ path: `${screenshots}-${locale}.png` });
      const editor = page.locator(
        '.gc-file-host[aria-busy="false"] .editor-scrollable',
      );
      await editor.click();
      await page.keyboard.press("Control+a");
      await page
        .context()
        .grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.evaluate(() =>
        navigator.clipboard.writeText("$$\\sum_{n=1}^{10} n = 55$$"),
      );
      await page.keyboard.press("Control+v");
      await preview.locator("munderover").waitFor();
      assert.equal(await fraction.count(), 0);
      await page.keyboard.press("Control+z");
      await fraction.waitFor();
      assert.equal(await preview.locator("math").count(), 4);
      assert.equal(await readFile(join(session.cwd, file), "utf8"), text);
      assert.deepEqual(errors, []);
      assert.deepEqual(requests, []);
      await page.close();
    }
  } finally {
    await browser?.close();
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
