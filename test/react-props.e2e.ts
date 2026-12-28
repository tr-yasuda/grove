import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import { Service } from "../src/service.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const original =
  'import { Badge } from "@/Badge";\nexport const preview = <Badge />;\nexport const marker = "another line";\nexport const rounded = Math.ro;\nexport type Result = Prom;\n';
const tsx = "src/App.tsx";
const jsx = "src/Preview.jsx";

function badgeSource(attribute: string) {
  return `export function Badge(props: {
  /** Text announced with the badge. */
  ${attribute}: string;
  /** Visual tone of the badge. */
  tone?: "info" | "warning";
}) {
  return null;
}
`;
}

async function editAttribute(page: Page, prefix: string) {
  const pane = page.locator('.gc-file-host[aria-busy="false"]');
  const openingTag = pane.locator(".view-line").filter({ hasText: "preview" });
  await openingTag.click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type(prefix);
  await page.keyboard.press("Control+Space");
  return openingTag;
}

test("別ファイルの JSX 属性を作業先ごとに補完し、保存前の本文だけに挿入する", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-react-props-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  const browser = await launchChromium();
  try {
    const repository = join(scratch, "repo");
    await mkdir(join(repository, "src"), { recursive: true });
    await writeFile(
      join(repository, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          jsx: "preserve",
          allowJs: true,
          paths: { "@/*": ["./src/*"] },
        },
        include: ["src"],
      }),
    );
    await writeFile(join(repository, "src", "Badge.tsx"), badgeSource("label"));
    for (const path of [tsx, jsx])
      await writeFile(join(repository, path), original);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");

    const handlers = {
      ...service.api,
      choose: async () => undefined,
      flushDraftStorage: () => {},
      reloadRenderer: async () => {},
      setDialogLanguage: () => {},
      pluginCatalog: async () => "",
      terminal: async () => {},
      input: () => {},
      terminalDrained: () => {},
    };
    const primary = await service.api.create(repository, "TSX の属性補完");
    const alternate = await service.api.create(repository, "JSX の属性補完");
    await writeFile(
      join(alternate.cwd, "src", "Badge.tsx"),
      badgeSource("caption"),
    );
    const screenshot = process.env.GROVE_REACT_PROPS_SCREENSHOT;
    for (const locale of ["ja", "en"] as const) {
      const isJapanese = locale === "ja";
      const session = isJapanese ? primary : alternate;
      const path = isJapanese ? tsx : jsx;
      const attribute = isJapanese ? "label" : "caption";
      const page = await browser.newPage({
        viewport: { width: isJapanese ? 1380 : 740, height: 800 },
      });
      page.setDefaultTimeout(10_000);
      const errors: string[] = [];
      let observingNativeCompletion = false;
      let completionConfigReads = 0;
      page.on("pageerror", (error) => errors.push(error.message));
      await page.exposeFunction(
        "invoke",
        async (operation: string, ...args: unknown[]) => {
          if (observingNativeCompletion && operation === "readSymbolConfig")
            completionConfigReads++;
          return dispatchDesktopRequest(handlers, operation, args);
        },
      );
      await page.addInitScript(
        ({ id, locale, path }) => {
          localStorage.setItem("grove.locale", locale);
          localStorage.setItem("current", JSON.stringify(id));
          localStorage.setItem("editing", "true");
          localStorage.setItem("selected", JSON.stringify(path));
          Reflect.set(window, "grove", {
            invoke: Reflect.get(window, "invoke"),
            on: () => () => {},
          });
        },
        { id: session.id, locale, path },
      );
      await page.goto(new URL("../dist/index.html", import.meta.url).href);
      const widget = page.locator(".suggest-widget.visible");
      if (isJapanese) {
        await page.getByRole("button", { name: /^問題 [1-9]/ }).waitFor();
        for (const [code, item] of [
          ["Math.ro", "round"],
          ["type Result = Prom", "Promise"],
        ]) {
          await page.locator(".view-line").filter({ hasText: code }).click();
          await page.keyboard.press("End");
          await page.keyboard.press("ArrowLeft");
          observingNativeCompletion = true;
          await page.keyboard.press("Control+Space");
          await widget.getByText(item, { exact: true }).waitFor();
          observingNativeCompletion = false;
          await page.keyboard.press("Escape");
        }
      }
      const openingTag = await editAttribute(page, attribute.slice(0, 2));
      const matching = widget.getByText(attribute, { exact: true });
      try {
        await matching.waitFor();
      } catch (error) {
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-failure.png`,
          });
        throw error;
      }
      assert.equal(await matching.count(), 1);
      await page.keyboard.press("Control+Space");
      const details = page.locator(".suggest-details");
      await details
        .getByText(`(property) ${attribute}: string`, { exact: true })
        .waitFor();
      await details
        .getByText("Text announced with the badge.", { exact: true })
        .waitFor();
      if (screenshot)
        await page.screenshot({ path: `${screenshot}-${locale}.png` });

      if (isJapanese) {
        await page.keyboard.press("Alt+Shift+ArrowDown");
        await widget.waitFor({ state: "hidden" });
        await page.keyboard.press("Escape");
        await page.keyboard.press("Control+Space");
        await matching.waitFor();
        assert.equal(completionConfigReads, 0);
      }
      await page.keyboard.press("Enter");
      await openingTag
        .filter({ hasText: new RegExp(`<Badge\\s+${attribute}/>`) })
        .waitFor();
      await page
        .locator(".view-line")
        .filter({ hasText: '"another line"' })
        .waitFor();
      assert.equal(await readFile(join(session.cwd, path), "utf8"), original);

      if (isJapanese) {
        page.once("dialog", (dialog) => dialog.accept());
        await page.getByRole("button", { name: /^JSX の属性補完/ }).click();
        await page
          .getByRole("button", { name: "ファイル", exact: true })
          .click();
        const alternateFile = page.getByTitle(tsx, { exact: true });
        if (!(await alternateFile.isVisible()))
          await page.getByTitle("src/", { exact: true }).click();
        await alternateFile.click();
        const alternateTag = await editAttribute(page, "ca");
        await widget.getByText("caption", { exact: true }).waitFor();
        assert.equal(
          await widget.getByText("label", { exact: true }).count(),
          0,
        );
        await page.keyboard.press("Enter");
        await alternateTag.filter({ hasText: /<Badge\s+caption\/>/ }).waitFor();
        assert.equal(
          await readFile(join(alternate.cwd, tsx), "utf8"),
          original,
        );
      }

      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
