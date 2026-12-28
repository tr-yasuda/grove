import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Browser } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = await mkdtemp(join(tmpdir(), "grove-next-routes-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repository = join(scratch, "repo");
const service = new Service(join(scratch, "profile.sqlite"), () => {});
const manifest = JSON.stringify({ dependencies: { next: "16.0.0" } });
const shop = "apps/shop/app/orders/page.tsx";
const help = "apps/help/src/app/orders/page.tsx";
const intro = "README.md";
let browser: Browser | undefined;

try {
  for (const [path, text] of [
    [intro, "確認メモ\n"],
    ["apps/shop/package.json", manifest],
    ["apps/help/package.json", manifest],
    [shop, "export default function Page() { return '注文の画面'; }\n"],
    [help, "export default function Page() { return 'ヘルプの画面'; }\n"],
  ]) {
    const file = join(repository, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
  }
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "注文とヘルプを用意する");
  const session = await service.api.create(
    repository,
    "Next.js のルートを調べる",
  );
  browser = await launchChromium();
  for (const locale of ["ja", "en"]) {
    const ja = locale === "ja";
    const page = await browser.newPage({
      viewport: { width: ja ? 1360 : 900, height: 820 },
    });
    page.setDefaultTimeout(4_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.exposeFunction("invoke", (method: string, ...args: unknown[]) =>
      dispatchDesktopRequest(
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
        method,
        args,
      ),
    );
    await page.addInitScript(
      ({ id, intro, locale }) => {
        localStorage.setItem("grove.locale", locale);
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify(intro));
        window.grove = { invoke: window.invoke, on: () => () => {} };
      },
      { id: session.id, intro, locale },
    );
    const baseline = process.env.GROVE_NEXT_ROUTES_BASELINE;
    await page.goto(
      baseline
        ? pathToFileURL(join(baseline, "index.html")).href
        : new URL("../dist/index.html", import.meta.url).href,
    );
    const editor = page.locator('.gc-file-host[aria-busy="false"]');
    await editor.locator(".view-lines").getByText("確認メモ").waitFor();
    const name = ja
      ? "Next.js のファイルルートを開く"
      : "Open Next.js file routes";
    async function showRoutes() {
      await page.keyboard.press("Control+Shift+P");
      const commands = page.getByRole("dialog", {
        name: ja ? "コマンドパレット" : "Command palette",
      });
      await commands.getByRole("combobox").fill("Next.js");
      await commands.getByRole("option", { name }).click();
    }
    await showRoutes();
    const routes = page.getByRole("dialog", { name });
    const filter = routes.getByRole("textbox");
    await filter.fill("/orders");
    const filterFocus = await filter.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        focused: document.activeElement === element,
        keyboard: element.matches(":focus-visible"),
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
      };
    });
    assert.deepEqual(filterFocus, {
      focused: true,
      keyboard: true,
      outlineStyle: "solid",
      outlineWidth: "2px",
    });
    const checkout = service.store.get(session.id).cwd;
    const shopRoute = routes.getByRole("button", { name: new RegExp(shop) });
    const helpRoute = routes.getByRole("button", { name: new RegExp(help) });
    await shopRoute.waitFor();
    await helpRoute.waitFor();
    const screenshots = process.env.GROVE_NEXT_ROUTES_SCREENSHOTS;
    if (screenshots)
      await page.screenshot({ path: `${screenshots}-${locale}.png` });
    if (ja) {
      const refresh = routes.getByRole("button", { name: "再読み込み" });
      const source = await readFile(join(checkout, shop), "utf8");
      await writeFile(join(checkout, shop), "externally edited");
      await shopRoute.click();
      await routes
        .getByRole("alert")
        .getByText(/変更され/)
        .waitFor();
      await writeFile(join(checkout, shop), source);
      await refresh.click();
      await shopRoute.waitFor();

      await rename(join(checkout, shop), join(checkout, shop + ".old"));
      await shopRoute.click();
      await routes
        .getByRole("alert")
        .getByText(/読み込めません/)
        .waitFor();
      await rename(join(checkout, shop + ".old"), join(checkout, shop));

      await page.keyboard.press("Escape");
      await editor.locator(".view-lines").click();
      await page.keyboard.press("End");
      await page.keyboard.insertText(" 未保存の追記");
      await editor
        .locator(".view-lines")
        .getByText(/未保存の追記/)
        .waitFor();
      await showRoutes();
      await helpRoute.click();
      await routes
        .getByRole("alert")
        .getByText(/保存してから/)
        .waitFor();
      await page.keyboard.press("Escape");
      await editor
        .locator(".view-lines")
        .getByText(/未保存の追記/)
        .waitFor();
      assert.equal(await readFile(join(checkout, intro), "utf8"), "確認メモ\n");
      await editor.locator(".view-lines").click();
      await page.keyboard.press("Control+z");
      await editor.locator(".view-lines").getByText("確認メモ").waitFor();
      await showRoutes();
    }
    await helpRoute.waitFor();
    await filter.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    assert(
      await helpRoute.evaluate((button) => button === document.activeElement),
      await page.evaluate(
        () =>
          document.activeElement?.getAttribute("aria-label") ??
          document.activeElement?.tagName,
      ),
    );
    await page.keyboard.press("Enter");
    await editor
      .locator(".view-lines")
      .getByText(/ヘルプの画面/)
      .waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser?.close();
  await service.shutdown();
  service.store.db.close();
  await rm(scratch, { force: true, recursive: true });
}
