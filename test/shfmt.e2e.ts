import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const file = "run.sh";
const saved =
  "\uFEFF#!/bin/bash\r\nif false;then\r\ncat <<-'PAYLOAD'\r\n\t\t  本文\r\nPAYLOAD\r\nfi\r\nprintf 'ready\\n'\r\n";
const draft = "if true;then\nprintf 'draft\\n'\nfi\n";
const formatted = "  printf 'draft\\n'";
const formattedSaved =
  "\uFEFF#!/bin/bash\r\nif false; then\r\n  cat <<-'PAYLOAD'\r\n\t\t  本文\r\nPAYLOAD\r\nfi\r\nprintf 'ready\\n'\r\n";
const formattedDraft = "if true; then\r\n  printf 'draft\\n'\r\nfi\r\n";

test("未保存のシェルスクリプトを整形して差分から適用し、Undo で元に戻す", async () => {
  const root = await mkdtemp(join(tmpdir(), "grove-shfmt-browser-"));
  const repository = join(root, "repo");
  const tools = join(root, "bin");
  const executable = join(tools, "shfmt");
  const originalPath = process.env.PATH;
  const inFlight = new Set<Promise<unknown>>();
  process.env.ADE_WORKTREES = join(root, "trees");
  const service = new Service(join(root, "sessions.sqlite"), () => {});
  try {
    await mkdir(repository);
    await mkdir(tools);
    if (process.env.GROVE_TEST_SHFMT)
      await symlink(process.env.GROVE_TEST_SHFMT, executable);
    else
      await writeFile(
        executable,
        `#!${process.execPath}
const { readFileSync } = require("node:fs");
if (process.argv.includes("--version")) { console.log("v3.14.1"); process.exit(0); }
const input = readFileSync(0, "utf8");
process.stdout.write(input
  .replace("if true;then\\nprintf", "if true; then\\n  printf")
  .replace("if false;then\\ncat <<-", "if false; then\\n  cat <<-"));
`,
        { mode: 0o700 },
      );
    process.env.PATH = [tools, originalPath].join(delimiter);
    await writeFile(join(repository, file), saved);
    await writeFile(
      join(repository, ".editorconfig"),
      "[*.sh]\nindent_style=space\nindent_size=2\n",
    );
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("config", "maintenance.auto", "false");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const browser = await launchChromium();
    try {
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
      for (const locale of ["ja", "en"] as const) {
        const ja = locale === "ja";
        const session = await service.api.create(repository, `Shell ${locale}`);
        const diskFile = join(session.cwd, file);
        if (ja && process.env.GROVE_TEST_SHFMT) {
          const runActual = async (source: string) => {
            const target = await service.api.prepareShfmt(session.id, file);
            assert("token" in target);
            return service.api.runShfmt(session.id, file, target.token, source);
          };
          const bash = "#!/bin/bash\narray=(one two)\n";
          assert.deepEqual(await runActual(bash), {
            kind: "formatted",
            text: bash,
          });
          assert.deepEqual(
            await runActual("\uFEFF#!/bin/sh\r\narray=(one two)\r\n"),
            { kind: "syntax" },
          );
          const config = join(session.cwd, ".editorconfig");
          const settings = await readFile(config, "utf8");
          try {
            await writeFile(config, settings + "shell_variant = posix\n");
            assert.deepEqual(await runActual(bash), { kind: "syntax" });
            await writeFile(config, settings + "ignore = true\n");
            assert.deepEqual(await runActual(bash), { kind: "ignored" });
          } finally {
            await writeFile(config, settings);
          }
          assert.equal(await readFile(diskFile, "utf8"), saved);
        }
        const page = await browser.newPage({
          viewport: ja
            ? { width: 1400, height: 800 }
            : { width: 850, height: 700 },
        });
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.setDefaultTimeout(7_000);
        let runs = 0;
        let lastReply: unknown;
        let submittedSource: unknown;
        let delay:
          | {
              ready: ReturnType<typeof deferred<void>>;
              release: ReturnType<typeof deferred<void>>;
            }
          | undefined;
        await page.exposeFunction(
          "invoke",
          (operation: string, ...args: unknown[]) => {
            const pending = Promise.resolve(
              dispatchDesktopRequest(handlers, operation, args),
            );
            inFlight.add(pending);
            return pending
              .then(async (result: unknown) => {
                if (operation !== "runShfmt") return result;
                runs++;
                submittedSource = args[3];
                lastReply = result;
                if (delay) {
                  const hold = delay;
                  hold.ready.resolve();
                  await hold.release.promise;
                }
                return result;
              })
              .finally(() => inFlight.delete(pending));
          },
        );
        await page.addInitScript(
          ({ id, path, locale }) => {
            localStorage.setItem("grove.locale", locale);
            localStorage.setItem("current", JSON.stringify(id));
            localStorage.setItem("editing", "true");
            localStorage.setItem("selected", JSON.stringify(path));
            const invoke: (
              operation: string,
              ...args: unknown[]
            ) => Promise<unknown> = Reflect.get(window, "invoke");
            let replies = 0;
            Reflect.set(window, "grove", {
              invoke: async (operation: string, ...args: unknown[]) => {
                const result = await invoke(operation, ...args);
                if (operation === "runShfmt")
                  Reflect.set(window, "shfmtReplies", ++replies);
                return result;
              },
              on: () => () => {},
            });
          },
          { id: session.id, path: file, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const host = page.locator('.gc-file-host[aria-busy="false"]');
        const lines = host.locator(".view-line");
        await lines.first().click();
        await page.keyboard.press("Control+End");
        await page.keyboard.insertText(draft);
        const actions = page.getByRole("button", {
          name: ja ? "このファイルの操作" : "Actions for this file",
        });
        await actions.click();
        await page
          .getByRole("searchbox")
          .fill(ja ? "Format with shfmt" : "shfmt で整形");
        const action = page.getByRole("button", {
          name: ja ? "shfmt で整形" : "Format with shfmt",
          exact: true,
        });
        await action.click();
        const approval = ja ? "shfmt を実行" : "Run shfmt";
        const confirmation = page.getByRole("dialog", { name: approval });
        await confirmation.getByText(file, { exact: true }).waitFor();
        await confirmation.getByText(session.cwd, { exact: true }).waitFor();
        await confirmation
          .getByText(join(session.cwd, ".editorconfig"), { exact: true })
          .waitFor();
        assert.equal(runs, 0);
        const screenshots = process.env.GROVE_SHFMT_SCREENSHOTS;
        if (screenshots)
          await page.screenshot({
            path: `${screenshots}-${locale}-confirm.png`,
          });
        await confirmation.getByRole("button", { name: approval }).click();
        await page.waitForFunction(
          () => Reflect.get(window, "shfmtReplies") === 1,
        );
        assert.equal(submittedSource, saved + draft.replaceAll("\n", "\r\n"));
        assert.deepEqual(lastReply, {
          kind: "formatted",
          text: formattedSaved + formattedDraft,
        });

        const preview = page.getByRole("dialog", {
          name: ja ? "整形の差分" : "Formatting preview",
        });
        await preview
          .locator(".original .view-line")
          .filter({ hasText: "if true;then" })
          .waitFor();
        const formattedLine = preview
          .locator(".modified .view-line")
          .filter({ hasText: formatted.trim() });
        await formattedLine.waitFor();
        assert.equal(
          (await formattedLine.textContent())?.replaceAll("\u00a0", " "),
          formatted,
        );
        const payloadColumn = (side: "original" | "modified") =>
          preview
            .locator(`.${side} .view-line`)
            .filter({ hasText: "本文" })
            .evaluate((line) => {
              const walker = document.createTreeWalker(
                line,
                NodeFilter.SHOW_TEXT,
              );
              for (
                let node = walker.nextNode();
                node;
                node = walker.nextNode()
              ) {
                const start = node.textContent?.indexOf("本文") ?? -1;
                if (start === -1) continue;
                const text = document.createRange();
                text.setStart(node, start);
                text.setEnd(node, start + 1);
                return Math.round(
                  text.getBoundingClientRect().left -
                    line.getBoundingClientRect().left,
                );
              }
              throw Error(
                "差分でヒアドキュメントの本文が見つかりませんでした。",
              );
            });
        assert.equal(
          await payloadColumn("original"),
          await payloadColumn("modified"),
        );
        const apply = preview.getByRole("button", {
          name: ja ? "適用" : "Apply",
          exact: true,
        });
        await apply.click({ trial: true });
        if (screenshots)
          await page.screenshot({
            path: `${screenshots}-${locale}-preview.png`,
          });
        assert.equal(await readFile(diskFile, "utf8"), saved);
        await apply.click();
        await lines.getByText("if true; then", { exact: true }).waitFor();
        assert.equal(await readFile(diskFile, "utf8"), saved);
        await host.locator(":focus").first().waitFor({ state: "attached" });
        await page.keyboard.press("Control+z");
        await lines.getByText("if true;then", { exact: true }).waitFor();
        const save = page.getByRole("button", {
          name: ja ? "保存" : "Save",
          exact: true,
        });
        await save.click();
        await page
          .getByText(ja ? "保存済み" : "Saved", { exact: true })
          .waitFor();
        assert.equal(
          await readFile(diskFile, "utf8"),
          saved + draft.replaceAll("\n", "\r\n"),
        );
        if (ja) {
          await action.click();
          await confirmation.getByRole("button", { name: approval }).click();
          await apply.click();
          await save.click();
          await page.getByText("保存済み", { exact: true }).waitFor();
          assert.equal(
            await readFile(diskFile, "utf8"),
            formattedSaved + formattedDraft,
          );
        } else {
          const hold = { ready: deferred<void>(), release: deferred<void>() };
          delay = hold;
          try {
            await action.click();
            await confirmation.getByRole("button", { name: approval }).click();
            await Promise.race([
              hold.ready.promise,
              pause(7_000, undefined, { ref: false }).then(() =>
                assert.fail("待機中の shfmt の応答が届きませんでした。"),
              ),
            ]);
            await lines.first().click();
            await page.keyboard.press("Control+End");
            await page.keyboard.insertText("# newer\n");
            await lines.getByText("# newer", { exact: true }).waitFor();
          } finally {
            hold.release.resolve();
            delay = undefined;
          }
          await page.waitForFunction(
            (expected) => Reflect.get(window, "shfmtReplies") === expected,
            runs,
          );
          assert.equal(await preview.count(), 0);
          await save.click();
          await page.getByText("Saved", { exact: true }).waitFor();
          assert.equal(
            await readFile(diskFile, "utf8"),
            saved + draft.replaceAll("\n", "\r\n") + "# newer\r\n",
          );
        }
        assert.deepEqual(errors, []);
        await page.close();
      }
    } finally {
      await browser.close();
    }
  } finally {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    // Saving schedules an inspect request that may still write a Git tree
    // after the browser's Saved label appears.
    await Promise.allSettled(inFlight);
    await service.shutdown();
    service.store.db.close();
    await rm(root, { force: true, recursive: true });
  }
});
