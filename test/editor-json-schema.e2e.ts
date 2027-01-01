import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { editorRequests } from "./fixtures/editorRequests.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = await mkdtemp(join(tmpdir(), "grove-editor-json-schema-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const service = new Service(join(scratch, "profile.sqlite"), () => {});
const calls = editorRequests(service.api);
const browser = await launchChromium();
const file = "orders.json";
const screenshots = process.env.GROVE_JSON_SCHEMA_SCREENSHOTS;
const saved = '{"$schema":"deployment.schema.json",\n"region":"east"}';
const schemaName = "deployment.schema.json";
const schema = JSON.stringify({
  type: "object",
  required: ["region"],
  properties: {
    ...Object.fromEntries(
      Array.from({ length: 105 }, (_, index) => [
        "property" + index,
        { type: "string" },
      ]),
    ),
    region: { enum: ["east", "west"] },
  },
});
try {
  const repository = join(scratch, "repo");
  await mkdir(repository);
  await writeFile(join(repository, file), saved);
  await writeFile(join(repository, schemaName), schema);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");

  const errors: string[] = [];

  for (const [locale, width] of [
    ["ja", 1280],
    ["en", 390],
  ] as const) {
    const session = await service.api.create(
      repository,
      `配備先を検査する ${locale}`,
    );
    const label = (ja: string, en: string) => (locale === "ja" ? ja : en);
    const page = await browser.newPage({ viewport: { width, height: 780 } });
    page.setDefaultTimeout(5_000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.exposeFunction("invoke", calls.invoke);
    await page.addInitScript(
      ({ id, file, locale }) => {
        localStorage.setItem("grove.locale", locale);
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify(file));
        window.grove = { invoke: window.invoke, on: () => () => {} };
      },
      { id: session.id, file, locale },
    );
    const requests: string[] = [];
    page.on("request", (request) => {
      if (/^https?:/.test(request.url())) requests.push(request.url());
    });
    try {
      await page.goto(new URL("../dist/index.html", import.meta.url).href);
      const host = page.locator('.gc-file-host[aria-busy="false"]');
      const focus = () => host.locator(".view-line").first().click();
      await focus();
      await page.keyboard.press("Control+End");
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("ArrowLeft");
      for (const _ of "east") await page.keyboard.press("Shift+ArrowLeft");
      await page.keyboard.insertText("north");
      await host
        .locator(".view-line")
        .filter({ hasText: '"region":"north"}' })
        .waitFor();
      const action = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const toggle = action(
        label("このファイルの操作", "Actions for this file"),
      );
      const issues = page.getByTestId("issues");
      async function toggleIssues() {
        if (!(await issues.isVisible())) await toggle.click();
        await issues.click();
        if ((await toggle.getAttribute("aria-expanded")) === "true")
          await toggle.click();
      }
      await toggleIssues();
      const problem = page
        .getByRole("region", { name: label("問題", "Problems") })
        .getByRole("button")
        .filter({ hasText: "deployment.schema.json" });
      await problem.waitFor();
      await toggleIssues();
      await toggle.click();
      const title = label("JSON スキーマ", "JSON Schema");
      await action(title).click();
      const dialog = page.getByRole("dialog", { name: title });
      const search = dialog.getByRole("combobox", {
        name: label("スキーマファイルを選ぶ", "Choose a schema file"),
      });
      await search.fill("deployment");
      const choice = dialog.getByRole("option", { name: schemaName });
      await choice.waitFor();
      if (screenshots)
        await page.screenshot({
          path: screenshots + "-choose-" + locale + ".png",
        });
      await choice.click();
      await dialog.waitFor({ state: "hidden" });
      await page.waitForFunction(() =>
        Boolean(document.activeElement?.closest(".gc-file-host")),
      );
      const warnings = page.getByText(label("警告 1 件", "1 warning"), {
        exact: true,
      });
      await warnings.waitFor();
      await host.locator(".squiggly-warning").first().waitFor();
      if (screenshots)
        await page.screenshot({
          path: screenshots + "-issue-" + locale + ".png",
        });
      await warnings.click();
      await page.keyboard.press("Backspace");
      await host
        .locator(".view-line")
        .filter({ hasText: '"region":}' })
        .waitFor();
      await page.keyboard.press("Control+Space");
      const west = host
        .locator(".suggest-widget .monaco-list-row")
        .filter({ hasText: "west" })
        .first();
      await west.waitFor();
      if (screenshots)
        await page.screenshot({
          path: screenshots + "-complete-" + locale + ".png",
        });
      await west.click();
      await page
        .getByText(label("問題なし", "No issues"), { exact: true })
        .waitFor();
      assert.match(await host.locator(".view-line").last().innerText(), /west/);
      await toggleIssues();
      await problem.waitFor({ state: "hidden" });
      await toggleIssues();
      await focus();
      await page.keyboard.press("Control+z");
      await page
        .getByText(
          label(
            "JSON の構文を直すと検査が再開します。",
            "Fix the JSON syntax to resume validation.",
          ),
          { exact: true },
        )
        .waitFor();
      await focus();
      await page.keyboard.press("Control+End");
      await page.keyboard.press("Control+Shift+Home");
      await page.keyboard.press("Backspace");
      await page.keyboard.insertText(
        '{"count":0.10000000000000001,\n"region": }',
      );
      await page
        .getByText(
          label(
            "精度を保てない数値があるため検査できません。",
            "Validation stopped because a number would lose precision.",
          ),
          { exact: true },
        )
        .waitFor();
      if (screenshots)
        await page.screenshot({
          path: screenshots + "-number-" + locale + ".png",
        });
      await focus();
      await page.keyboard.press("Control+End");
      await page.keyboard.press("Control+Shift+Home");
      await page.keyboard.press("Backspace");
      await page.keyboard.insertText(
        '{"$schema":"deployment.schema.json",\n"re":"west"}',
      );
      await page.keyboard.press("Home");
      for (let step = 0; step < 3; step++)
        await page.keyboard.press("ArrowRight");
      await page.keyboard.press("Control+Space");
      const region = host
        .locator(".suggest-widget .monaco-list-row")
        .filter({ hasText: "region" })
        .first();
      await region.waitFor();
      if (screenshots)
        await page.screenshot({
          path: screenshots + "-key-" + locale + ".png",
        });
      await region.click();
      await host
        .locator(".view-line")
        .filter({ hasText: '"region":"west"' })
        .waitFor();
      await page
        .getByText(label("問題なし", "No issues"), { exact: true })
        .waitFor();
      await focus();
      await page.keyboard.press("Control+End");
      await page.keyboard.press("Control+Shift+Home");
      await page.keyboard.press("Backspace");
      await page.keyboard.insertText(
        '{"$schema":"deployment.schema.json",\n"p":"west"}',
      );
      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("Control+Space");
      const options = host.locator(".suggest-widget .monaco-list-row");
      await options.filter({ hasText: "property0" }).first().waitFor();
      await page.keyboard.type("roperty104");
      const lastKey = options.filter({ hasText: "property104" }).first();
      await lastKey.waitFor();
      if (screenshots)
        await page.screenshot({
          path: screenshots + "-refine-" + locale + ".png",
        });
      await lastKey.click();
      await host
        .locator(".view-line")
        .filter({ hasText: '"property104":"west"' })
        .waitFor();
      await warnings.waitFor();
      await action(label("解除", "Detach")).click();
      await toggleIssues();
      await problem.waitFor();
      assert.equal(
        await page
          .getByRole("button", { name: title + " · " + schemaName })
          .filter({ visible: true })
          .count(),
        0,
      );
      assert.equal(await service.api.read(session.id, file), saved);
      assert.deepEqual(requests, []);
      assert.deepEqual(errors, []);
    } catch (error) {
      if (screenshots)
        await page
          .screenshot({ path: screenshots + "-error-" + locale + ".png" })
          .catch(() => {});
      throw error;
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
  await calls.drain();
  await service.shutdown();
  service.store.db.close();
  await rm(scratch, { recursive: true, force: true });
}
