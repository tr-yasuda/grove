import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { editorRequests } from "./fixtures/editorRequests.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const path = "build.yaml";
const original = [
  "before: &default red",
  "current: blue",
  "automatic:",
  "replace: [*debug, kept]",
  "ahead: &future gold",
  "---",
  "local: &isolated cyan",
  "boundary:",
  'quoted: "*" # *',
  "block: |",
  "  *",
  "",
].join("\n");
const screenshots = process.env.GROVE_YAML_ALIAS_SCREENSHOTS;
const otherWorktreeSource = "other: &alternate silver\nautomatic:\n";

test("編集中の YAML で現在の文書のアンカーを補完する", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-yaml-alias-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  const requests = editorRequests(service.api);
  try {
    await mkdir(repository);
    await writeFile(join(repository, path), original);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const otherWorktree = await service.api.create(repository, "別作業の YAML");
    await writeFile(join(otherWorktree.cwd, path), otherWorktreeSource);

    const browser = await launchChromium();
    try {
      for (const locale of ["ja", "en"]) {
        const session = await service.api.create(repository, `YAML ${locale}`);
        const page = await browser.newPage({
          viewport: { width: locale === "ja" ? 1280 : 390, height: 720 },
        });
        page.setDefaultTimeout(6_000);
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        try {
          await page.exposeFunction("invoke", requests.invoke);
          await page.addInitScript(
            ({ id, path, locale }) => {
              localStorage.setItem("grove.locale", locale);
              localStorage.setItem("current", JSON.stringify(id));
              localStorage.setItem("editing", "true");
              localStorage.setItem("selected", JSON.stringify(path));
              Reflect.set(window, "grove", {
                invoke: Reflect.get(window, "invoke"),
                on: () => () => {},
              });
            },
            { id: session.id, path, locale },
          );

          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          const pane = page.locator('.gc-file-host[aria-busy="false"]');
          const lines = pane.locator(".view-line");
          const widget = page.locator(".suggest-widget.visible");
          const candidate = (name: string) =>
            widget.getByText(`*${name}`, { exact: true });
          const anchorDetail = (line: number) =>
            locale === "ja"
              ? `YAML アンカー・${line} 行目`
              : `YAML anchor · line ${line}`;
          const placeCaret = async (line: string | RegExp, suffix = "") => {
            await lines.filter({ hasText: line }).click();
            await page.keyboard.press("End");
            for (const _character of suffix)
              await page.keyboard.press("ArrowLeft");
          };

          await lines.filter({ hasText: "current: blue" }).click();
          await page.keyboard.press("Home");
          await page.keyboard.press("Shift+End");
          await page.keyboard.insertText("current: &default blue");
          await placeCaret("automatic:");
          await page.keyboard.type(" *");
          await candidate("default").waitFor();
          await widget.getByText(anchorDetail(2), { exact: true }).waitFor();
          assert.equal(await candidate("default").count(), 1);
          assert.equal(await candidate("future").count(), 0);
          assert.equal(await candidate("isolated").count(), 0);
          if (screenshots)
            await page.screenshot({ path: `${screenshots}-${locale}.png` });

          await page.keyboard.press("Enter");
          await lines.filter({ hasText: /automatic:\s+\*default$/ }).waitFor();
          assert.equal(
            await readFile(join(session.cwd, path), "utf8"),
            original,
          );

          await placeCaret("automatic:", "efault");
          await page.keyboard.press("Control+Space");
          await candidate("default").waitFor();
          await page.keyboard.press("Alt+Shift+ArrowDown");
          await candidate("default").waitFor({ state: "hidden" });
          await page.keyboard.press("Escape");
          await lines
            .filter({ hasText: /replace:\s+\[\*debug,\s+kept\]$/ })
            .waitFor();

          await placeCaret("replace:", "bug, kept]");
          await page.keyboard.press("Control+Space");
          await candidate("default").waitFor();
          await page.keyboard.press("Enter");
          await lines
            .filter({ hasText: /replace:\s+\[\*default,\s+kept\]$/ })
            .waitFor();
          await page.keyboard.press("Control+z");
          await lines
            .filter({ hasText: /replace:\s+\[\*debug,\s+kept\]$/ })
            .waitFor();

          await placeCaret("replace:", "bug, kept]");
          await page.keyboard.press("Control+Space");
          await candidate("default").waitFor();
          await page.keyboard.type("z");
          await candidate("default").waitFor({ state: "hidden" });
          await page.keyboard.press("Enter");
          await lines.filter({ hasText: /replace:\s+\[\*dez$/ }).waitFor();
          await page.keyboard.press("Control+z");

          await placeCaret("boundary:");
          await page.keyboard.type(" *iso");
          await candidate("isolated").waitFor();
          await page.keyboard.press("Escape");
          for (let i = 0; i < 5; i++) await page.keyboard.press("Backspace");
          await placeCaret("boundary:");
          await page.keyboard.type(" *");
          await candidate("isolated").waitFor();
          await widget.getByText(anchorDetail(7), { exact: true }).waitFor();
          assert.equal(await candidate("default").count(), 0);
          assert.equal(await candidate("future").count(), 0);
          await page.keyboard.press("Enter");
          await lines.filter({ hasText: /boundary:\s+\*isolated$/ }).waitFor();

          for (const [line, suffix] of [
            [/^quoted:/, ""],
            [/^quoted:/, '" # *'],
            [/^\s+\*$/, ""],
          ] as const) {
            await placeCaret(line, suffix);
            await page.keyboard.press("Control+Space");
            await widget
              .getByText("No suggestions.", { exact: true })
              .filter({ visible: true })
              .or(widget.getByRole("option").first())
              .waitFor();
            assert.equal(
              await widget.getByText(/YAML (アンカー|anchor)/).count(),
              0,
            );
            await page.keyboard.press("Escape");
          }

          if (locale === "ja") {
            await placeCaret("boundary:");
            await page.keyboard.press("Control+Space");
            await candidate("isolated").waitFor();
            page.once("dialog", (dialog) => dialog.accept());
            await page.getByRole("button", { name: /^別作業の YAML/ }).click();
            await page
              .getByRole("button", { name: "ファイル", exact: true })
              .click();
            await page.getByTitle(path, { exact: true }).click();
            await lines
              .filter({ hasText: "other: &alternate silver" })
              .waitFor();
            await placeCaret("automatic:");
            await page.keyboard.type(" *");
            await candidate("alternate").waitFor();
            assert.equal(await candidate("isolated").count(), 0);
            assert.equal(await candidate("default").count(), 0);
            await page.keyboard.press("Enter");
            await lines
              .filter({ hasText: /automatic:\s+\*alternate$/ })
              .waitFor();
            assert.equal(
              await readFile(join(otherWorktree.cwd, path), "utf8"),
              otherWorktreeSource,
            );
          }
          assert.deepEqual(errors, []);
        } catch (error) {
          if (screenshots)
            await page.screenshot({
              path: `${screenshots}-${locale}-failure.png`,
            });
          throw error;
        } finally {
          await page.close();
        }
      }
    } finally {
      await browser.close();
    }
  } finally {
    await requests.drain();
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
