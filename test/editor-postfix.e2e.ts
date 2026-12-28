import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = await mkdtemp(join(tmpdir(), "grove-editor-postfix-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const service = new Service(join(scratch, "profile.sqlite"), () => {});
const browser = await launchChromium();
const file = "checks.tsx";
const saved = [
  "declare function ready(): boolean;",
  "function preview() {",
  "  ready()",
  "}",
  "",
].join("\n");

try {
  const repository = join(scratch, "repo");
  await mkdir(repository);
  await writeFile(join(repository, file), saved);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(
    repository,
    "後置テンプレートを展開する",
  );
  const errors: string[] = [];
  const elapsed: number[] = [];

  for (const locale of ["ja", "en"] as const) {
    const ja = locale === "ja";
    const page = await browser.newPage({
      viewport: { width: ja ? 1250 : 790, height: 780 },
    });
    page.setDefaultTimeout(10_000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.exposeFunction(
      "invoke",
      (operation: string, ...args: unknown[]) => {
        assert(Object.hasOwn(service.api, operation), operation);
        const method: unknown = Reflect.get(service.api, operation);
        assert(typeof method === "function", operation);
        return Reflect.apply(method, service.api, args);
      },
    );
    await page.addInitScript(
      ({ session, file, locale }) => {
        localStorage.setItem("grove.locale", locale);
        localStorage.setItem("current", JSON.stringify(session));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify(file));
        window.grove = { invoke: window.invoke, on: () => () => {} };
      },
      { session: session.id, file, locale },
    );
    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    const hostSelector = '.gc-file-host[aria-busy="false"]';
    const host = page.locator(hostSelector);
    const lines = host.locator(".view-line");
    const target = lines.nth(2);
    const suffix = ja ? ".if" : ".ifnot";
    await target.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(suffix);
    await target.filter({ hasText: `ready()${suffix}` }).waitFor();

    if (ja) {
      await page.keyboard.press("Escape");
      await page.keyboard.press("Tab");
      await target.filter({ hasText: "ready().if" }).waitFor();
      assert.equal(await lines.filter({ hasText: /if \(ready/ }).count(), 0);
      await page.keyboard.press("ControlOrMeta+z");
      await target.filter({ hasText: "ready().if" }).waitFor();

      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.imeSetComposition", {
        text: "に",
        selectionStart: 1,
        selectionEnd: 1,
      });
      const composing = host.and(
        page.locator('[data-editor-composing="true"]'),
      );
      await composing.waitFor();
      await page.keyboard.press("ControlOrMeta+Alt+Enter");
      assert.equal(await lines.filter({ hasText: /if \(ready/ }).count(), 0);
      await cdp.send("Input.imeSetComposition", {
        text: "",
        selectionStart: 0,
        selectionEnd: 0,
      });
      await composing.waitFor({ state: "hidden" });
      await target.filter({ hasText: "ready().if" }).waitFor();
      await cdp.detach();
    }

    await page.keyboard.press("Shift+F10");
    const action = page.getByRole("menuitem", {
      name: ja ? /後置テンプレートを展開/ : /Expand postfix template/,
    });
    await action.waitFor();
    const screenshots = process.env.GROVE_POSTFIX_SCREENSHOTS;
    if (screenshots) {
      await action.hover();
      await page.screenshot({ path: join(screenshots, `menu-${locale}.png`) });
    }
    if (ja) await page.keyboard.press("Escape");
    const started = performance.now();
    if (ja) {
      await page.keyboard.press("ControlOrMeta+Alt+Enter");
    } else {
      // Monaco 0.58 enables mouseup 100 ms after rendering the menu.
      await action.click({ delay: 100 });
    }

    const condition = ja ? "if (ready()) {" : "if (!(ready())) {";
    await lines.filter({ hasText: condition }).waitFor();
    elapsed.push(Math.round(performance.now() - started));
    if (screenshots)
      await page.screenshot({
        path: join(screenshots, `expanded-${locale}.png`),
      });
    assert(
      await host.evaluate((element) =>
        element.contains(document.activeElement),
      ),
    );
    await page.keyboard.insertText("return");
    const body = lines.filter({ hasText: /^\s*return$/u });
    await page.waitForFunction(
      ({ hostSelector, condition }) => {
        const lines = Array.from(
          document.querySelectorAll(`${hostSelector} .view-line`),
        );
        const text = (line: Element) =>
          line.textContent?.replaceAll("\u00a0", " ") ?? "";
        const conditionLine = lines.find(
          (line) => text(line).trim() === condition,
        );
        const bodyLine = lines.find((line) =>
          /^ {4}return\s*$/u.test(text(line)),
        );
        if (!conditionLine || !bodyLine) return false;
        const conditionBounds = conditionLine.getBoundingClientRect();
        const bodyBounds = bodyLine.getBoundingClientRect();
        return (
          conditionBounds.height > 0 &&
          bodyBounds.height > 0 &&
          bodyBounds.y === conditionBounds.bottom
        );
      },
      { hostSelector, condition },
    );
    await page.keyboard.press("ControlOrMeta+z");
    await body.waitFor({ state: "hidden" });
    await page.keyboard.press("ControlOrMeta+z");
    await target.filter({ hasText: `ready()${suffix}` }).waitFor();
    assert.equal(await readFile(join(session.cwd, file), "utf8"), saved);
    await page.close();
  }
  assert.deepEqual(errors, []);
  process.stdout.write(
    `後置テンプレートのメニュー・キー操作・IME・入力位置・Undo を確認しました。展開表示まで ${elapsed.join(" / ")} ms。\n`,
  );
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  await rm(scratch, { recursive: true, force: true });
}
