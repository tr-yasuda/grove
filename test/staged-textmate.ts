import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { _electron, type Page } from "playwright";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const [application, bundlePath] = process.argv.slice(2);
assert(
  application && bundlePath,
  "ステージ済みアプリのディレクトリーと OCaml.tmbundle を指定してください。",
);
const project = resolve(application);
const input = resolve(bundlePath);
const electron: unknown = createRequire(import.meta.url)("electron");
assert(typeof electron === "string");
const xdotool = process.env.GROVE_XDOTOOL ?? "xdotool";
const scratch = await mkdtemp(join(tmpdir(), "grove-staged-textmate-"));
const profile = join(scratch, "profile");
const repo = join(scratch, "repo");
const downloads = join(scratch, "bundles");
const bundle = join(downloads, basename(input));
process.env.ADE_WORKTREES = join(scratch, "trees");

function x11(...args: string[]) {
  return execFileSync(xdotool, args, {
    encoding: "utf8",
    timeout: 3_000,
  }).trim();
}

async function picker() {
  for (let attempt = 0; attempt < 30; attempt++) {
    const window = spawnSync(
      xdotool,
      ["search", "--onlyvisible", "--name", "^Choose a TextMate bundle$"],
      { encoding: "utf8", timeout: 3_000 },
    );
    if (window.status === 0) return window.stdout.trim().split("\n")[0];
    await delay(100);
  }
  throw Error("Electron の TextMate フォルダー選択が開きませんでした。");
}

async function expectComment(page: Page) {
  const comment = page
    .locator(".gc-file-host .gc-textmate-comment")
    .filter({ hasText: "second comment line" });
  await comment.waitFor();
  assert.equal(
    await comment.evaluate((token) => getComputedStyle(token).color),
    "rgb(125, 149, 137)",
  );
}

try {
  await mkdir(profile);
  await mkdir(repo);
  await mkdir(downloads);
  await cp(input, bundle, { recursive: true });
  await writeFile(
    join(repo, "sample.ml"),
    "let example = 2\n(* first comment line\nsecond comment line *)\n",
  );
  await writeFile(
    join(repo, "sample.mll"),
    "{\n(* first comment line\nsecond comment line *)\n}\nrule token = parse\n| eof { EOF }\n",
  );
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const service = new Service(join(profile, "grove.sqlite"), () => {});
  const session = await service.api.create(repo, "TextMate staged");
  service.store.db.close();
  for (const path of ["sample.ml", "sample.mll"]) {
    const app = await _electron.launch({
      executablePath: electron,
      args: [
        project,
        `--user-data-dir=${profile}`,
        "--ozone-platform=x11",
        "--xdg-portal-required-version=999",
      ],
      cwd: project,
      env: {
        ...process.env,
        GTK_USE_PORTAL: "0",
        GDK_BACKEND: "x11",
        GTK_THEME: "Adwaita",
        XDG_CONFIG_HOME: join(scratch, "config"),
        XDG_DATA_HOME: join(scratch, "data"),
      },
      chromiumSandbox: true,
      timeout: 15_000,
    });
    try {
      await app.evaluate(
        ({ app }, directory) => app.setPath("downloads", directory),
        downloads,
      );
      const page = await app.firstWindow();
      page.setDefaultTimeout(10_000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (/content.security.policy/i.test(message.text()))
          errors.push(message.text());
      });
      await page.evaluate(
        ({ id, path }) => {
          localStorage.setItem("grove.locale", "en");
          localStorage.setItem("current", JSON.stringify(id));
          localStorage.setItem("selected", JSON.stringify(path));
          localStorage.setItem("editing", "true");
        },
        { id: session.id, path },
      );
      await page.reload();
      if (path === "sample.ml") {
        await page.getByTestId("settings").click();
        await page
          .getByRole("button", { name: "Choose TextMate bundle" })
          .click();
        const window = await picker();
        x11("windowfocus", "--sync", window);
        const size = x11("getwindowgeometry", "--shell", window);
        const width = Number(size.match(/^WIDTH=(\d+)$/m)?.[1]);
        const height = Number(size.match(/^HEIGHT=(\d+)$/m)?.[1]);
        assert(width > 300 && height > 240);
        x11("mousemove", "--window", window, "245", "83", "click", "1");
        x11(
          "mousemove",
          "--window",
          window,
          String(width - 45),
          String(height - 22),
          "click",
          "1",
        );
        const register = page.getByRole("button", { name: "Register bundle" });
        try {
          await register.waitFor();
        } catch (error) {
          const open = spawnSync(
            xdotool,
            ["search", "--onlyvisible", "--name", "^Choose a TextMate bundle$"],
            { encoding: "utf8", timeout: 3_000 },
          );
          throw Error(
            `フォルダー選択の状態 ${open.status}。設定の表示 ${await page.getByRole("region", { name: "TextMate syntax highlighting" }).innerText()}。画面エラー ${errors.join(", ")}`,
            { cause: error },
          );
        }
        assert.match(
          await page
            .getByRole("region", { name: "TextMate syntax highlighting" })
            .innerText(),
          /\.ml, \.mli, \.mll, \.mly/,
        );
        await register.click();
        await page.keyboard.press("Escape");
      }
      await expectComment(page);
      assert.deepEqual(errors, []);
      const screenshots = process.env.GROVE_TEXTMATE_SCREENSHOTS;
      if (screenshots)
        await page.screenshot({ path: `${screenshots}-${path}.png` });
    } finally {
      await app.close();
    }
  }
  process.stdout.write(
    "ステージ済み Electron で TextMate バンドルを登録し、再起動前後に色付けを確認しました。\n",
  );
} finally {
  await rm(scratch, { recursive: true, force: true });
}
