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
import type { Locator, Page } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const saved = `---
lockfileVersion: '9.0'
importers:
  .:
    packageManagerDependencies:
      pnpm:
        specifier: 12.30.1
        version: 12.30.1
snapshots:
  pnpm@12.30.1: {}
---
lockfileVersion: '9.0'
importers:
  .:
    devDependencies:
      main:
        specifier: ^1.0.0
        version: 1.0.0(host@2.0.0)
  packages/app:
    dependencies:
      alternate:
        specifier: ^2.0.0
        version: 2.0.0
snapshots:
  main@1.0.0(host@2.0.0):
    dependencies:
      target: 1.2.0
  alternate@2.0.0:
    optionalDependencies:
      target: 2.1.0
  target@1.2.0: {}
  target@2.1.0: {}
  target@2.2.0: {}
`;
const peerGroups = Array.from(
  { length: 150 },
  (_, index) => `(long-peer-${index}@1.0.0)`,
).join("");
const longVersion = `4.0.0${peerGroups}`;
const longSnapshot = `long-target@${longVersion}`;
const nested = `lockfileVersion: '9.0'
settings:
  peersSuffixMaxLength: 4096
importers:
  .:
    dependencies:
      target:
        specifier: ^3.0.0
        version: 3.0.0
      long-target:
        specifier: ^4.0.0
        version: '${longVersion}'
snapshots:
  target@3.0.0: {}
  ? '${longSnapshot}'
  : {}
`;
const scratch = mkdtempSync(join(tmpdir(), "grove-pnpm-paths-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repository = join(scratch, "repository");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();
const screenshots = process.env.GROVE_PNPM_PATHS_SCREENSHOTS;
const modifier = process.platform === "darwin" ? "Meta" : "Control";

try {
  mkdirSync(repository);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  writeFileSync(join(repository, "pnpm-lock.yaml"), saved);
  mkdirSync(join(repository, "nested"));
  writeFileSync(join(repository, "nested", "pnpm-lock.yaml"), nested);
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repository, "依存経路の確認");
  const errors: string[] = [];

  async function openLockfile(
    locale: "ja" | "en",
    width: number,
    holdResult = false,
  ) {
    const page = await browser.newPage({ viewport: { width, height: 780 } });
    page.setDefaultTimeout(5_000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.exposeFunction(
      "invoke",
      (method: string, ...args: unknown[]) => {
        assert(Object.hasOwn(service.api, method), method);
        const operation: unknown = Reflect.get(service.api, method);
        assert(typeof operation === "function", method);
        return Reflect.apply(operation, service.api, args);
      },
    );
    await page.addInitScript(
      ({ id, locale }) => {
        localStorage.setItem("grove.locale", locale);
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify("pnpm-lock.yaml"));
        window.grove = { invoke: window.invoke, on: () => () => {} };
      },
      { id: session.id, locale },
    );
    if (holdResult) {
      await page.addInitScript(() => {
        window.Worker = class extends Worker {
          constructor(url: string | URL, options?: WorkerOptions) {
            super(url, options);
            if (!String(url).includes("/pnpmPaths.worker-")) return;
            this.addEventListener("message", (event) => {
              const root = document.documentElement;
              if (event.data.type !== "paths" || root.dataset.pnpmHeld) return;
              event.stopImmediatePropagation();
              root.dataset.pnpmHeld = "true";
              const receive = this.onmessage;
              document.addEventListener(
                "release-pnpm-reply",
                () => {
                  receive?.call(this, event);
                  root.dataset.pnpmReleased = "true";
                },
                { once: true },
              );
            });
          }
        };
      });
    }
    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
    return page;
  }

  async function search(
    page: Page,
    panel: Locator,
    locale: "ja" | "en",
    name: string,
  ) {
    const query = panel.getByRole("textbox", {
      name: locale === "ja" ? "パッケージ名" : "Package name",
    });
    await query.fill(name);
    await panel
      .getByRole("button", {
        name: locale === "ja" ? "検索" : "Find",
        exact: true,
      })
      .and(page.locator(":enabled"))
      .waitFor();
    await query.press("Enter");
    return query;
  }

  const page = await openLockfile("ja", 1280);
  await page.getByRole("button", { name: "依存経路", exact: true }).click();
  const panel = page.getByRole("region", { name: "依存経路", exact: true });
  const query = await search(page, panel, "ja", "target");
  await panel.getByText("main@1.0.0(host@2.0.0)", { exact: true }).waitFor();
  await panel.getByText("target@1.2.0", { exact: true }).waitFor();

  const project = panel.getByRole("combobox", { name: "ワークスペース" });
  await project.selectOption("packages/app");
  assert.equal(await panel.getByRole("listitem").count(), 0);
  await search(page, panel, "ja", "target");
  await panel.getByText("alternate@2.0.0", { exact: true }).waitFor();
  await panel.getByText("target@2.1.0", { exact: true }).waitFor();
  await panel.getByText("[任意依存]", { exact: true }).waitFor();

  await page
    .locator('.gc-file-host[aria-busy="false"] .view-line')
    .first()
    .click();
  await page.keyboard.press(`${modifier}+End`);
  await page
    .locator(".gc-file-host .view-line")
    .filter({ hasText: "target: 2.1.0" })
    .click();
  await page.keyboard.press("End");
  for (let offset = 0; offset < "2.1.0".length; offset++) {
    await page.keyboard.press("Shift+ArrowLeft");
  }
  await page.keyboard.insertText("2.2.0");
  await panel
    .getByRole("alert")
    .getByText("ロックファイルが変更されました。", { exact: false })
    .waitFor();
  assert.equal(await panel.getByRole("listitem").count(), 0);

  await panel.getByRole("button", { name: "読み直す", exact: true }).click();
  await search(page, panel, "ja", "target");
  assert.equal(await project.inputValue(), "packages/app");
  await panel.getByText("target@2.2.0", { exact: true }).waitFor();
  assert.equal(
    await panel.getByText("target@2.1.0", { exact: true }).count(),
    0,
  );
  if (screenshots) await page.screenshot({ path: `${screenshots}-ja.png` });

  await query.evaluate((element) => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
        isComposing: true,
      }),
    );
  });
  await query.waitFor({ state: "visible" });
  await query.press("Escape");
  await panel.waitFor({ state: "hidden" });
  await page
    .locator(".gc-file-host :focus")
    .first()
    .waitFor({ state: "attached" });
  assert.equal(
    readFileSync(join(session.cwd, "pnpm-lock.yaml"), "utf8"),
    saved,
  );
  await page.close();

  const english = await openLockfile("en", 820, true);
  const tool = english.getByRole("button", {
    name: "Dependency paths",
    exact: true,
  });
  const englishPanel = english.getByRole("region", {
    name: "Dependency paths",
    exact: true,
  });
  await tool.click();
  await search(english, englishPanel, "en", "target");
  await english
    .locator('html[data-pnpm-held="true"]')
    .waitFor({ state: "attached" });

  await english.keyboard.press("Shift");
  await english.keyboard.press("Shift");
  await english.getByTestId("search").fill("nested/pnpm-lock.yaml");
  await english
    .locator(".palette .selected")
    .filter({ hasText: "pnpm-lock.yaml" })
    .waitFor();
  await english.keyboard.press("Enter");
  await englishPanel.waitFor({ state: "hidden" });
  await tool.click();
  await search(english, englishPanel, "en", "target");
  await englishPanel.getByText("target@3.0.0", { exact: true }).waitFor();

  await english.evaluate(() =>
    document.dispatchEvent(new Event("release-pnpm-reply")),
  );
  await english
    .locator('html[data-pnpm-released="true"]')
    .waitFor({ state: "attached" });
  assert.equal(
    await englishPanel.getByText("target@1.2.0", { exact: true }).count(),
    0,
  );
  await englishPanel.getByText("target@3.0.0", { exact: true }).waitFor();
  if (screenshots) await english.screenshot({ path: `${screenshots}-en.png` });
  await search(english, englishPanel, "en", "long-target");
  const displayed = englishPanel.getByText(longSnapshot, { exact: true });
  await displayed.waitFor();
  const copied = await displayed.textContent();
  assert.equal(copied, longSnapshot);
  const longQuery = englishPanel.getByRole("textbox", { name: "Package name" });
  await longQuery.fill(copied);
  await displayed.waitFor({ state: "hidden" });
  assert.equal(await longQuery.inputValue(), longSnapshot);
  await longQuery.press("Enter");
  await displayed.waitFor();
  assert.equal(
    readFileSync(join(session.cwd, "nested", "pnpm-lock.yaml"), "utf8"),
    nested,
  );
  assert.deepEqual(errors, []);
} catch (error) {
  const page = browser.contexts().at(-1)?.pages().at(-1);
  if (screenshots && page) {
    await page
      .screenshot({ path: `${screenshots}-failure.png` })
      .catch(() => {});
  }
  throw error;
} finally {
  await browser.close();
  service.store.db.close();
  rmSync(scratch, { recursive: true, force: true });
}
