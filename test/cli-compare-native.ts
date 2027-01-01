import { withTestApp } from "./fixtures/closeTestApp.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { _electron } from "playwright";

const root = resolve(import.meta.dirname, "..");
const executablePath: unknown = createRequire(import.meta.url)("electron");
assert(typeof executablePath === "string");
const scratch = realpathSync(
  mkdtempSync(join(tmpdir(), "grove-compare-native-")),
);
const args = [
  process.env.GROVE_CLI_OPEN_APP ?? root,
  "--user-data-dir=" + join(scratch, "profile"),
  ...process.argv.slice(2),
  "compare",
  "--",
];
const timeout = 15000;
const originals = ["赤\ncommon\r\nlast", "緑\r\ncommon\nlast", "青"];
const screenshots = process.env.GROVE_CLI_COMPARE_SCREENSHOTS;
try {
  const paths = originals.map((color, index) => {
    const directory = "版 " + index;
    mkdirSync(join(scratch, directory));
    const name = join(directory, "価格.txt");
    writeFileSync(join(scratch, name), color + "\r\n");
    return name;
  });
  const app = await _electron.launch({
    executablePath,
    args: [...args, ...paths],
    cwd: scratch,
    chromiumSandbox: true,
    timeout,
  });
  await withTestApp(app, async () => {
    const page = await app.firstWindow();
    page.setDefaultTimeout(timeout);
    const compare = page.getByRole("dialog", { name: "ファイルを比較" });
    const pair = compare.getByRole("combobox", {
      name: "比較するファイルの組み合わせ",
    });
    const checkPair = async (left: string, right: string) => {
      for (const name of [left, right])
        await compare
          .locator(".view-line")
          .filter({ hasText: name })
          .first()
          .waitFor();
      await compare.locator(".line-insert").first().waitFor();
    };
    await checkPair("赤", "緑");
    await compare.getByText("改行コードが異なります。").waitFor();
    if (screenshots)
      await page.screenshot({ path: screenshots + "-initial.png" });
    await pair.selectOption("1");
    await checkPair("赤", "青");
    await pair.selectOption("2");
    await checkPair("緑", "青");
    await compare.getByRole("button", { name: "左右を入れ替え" }).click();
    await compare
      .locator(".original-in-monaco-diff-editor .view-line")
      .filter({ hasText: "青" })
      .first()
      .waitFor();
    if (screenshots) {
      await page.setViewportSize({ width: 500, height: 700 });
      await compare.locator(".modified .line-delete").first().waitFor();
      await page.screenshot({ path: screenshots + "-narrow.png" });
    }
    await page.keyboard.press("Escape");
    await compare.waitFor({ state: "hidden" });
    const send = async (...files: string[]) => {
      assert(typeof executablePath === "string");
      await promisify(execFile)(executablePath, [...args, ...files], {
        cwd: scratch,
        timeout,
        killSignal: "SIGKILL",
      });
    };
    await send(...paths.slice(0, 2));
    await checkPair("赤", "緑");
    assert.equal(await pair.count(), 0);
    await page.keyboard.press("Escape");
    await compare.waitFor({ state: "hidden" });
    await send();
    const blank = page.getByRole("dialog", {
      name: "テキストを比較",
      exact: true,
    });
    const input = blank.getByLabel("左のテキスト");
    await input.fill("入力を残す");
    await send(...paths);
    await blank.getByText(/端末で同じコマンドを実行/).waitFor();
    assert.equal(await input.inputValue(), "入力を残す");
    await blank.getByRole("button", { name: "比較を閉じる" }).click();
    await page.getByRole("button", { name: "入力を破棄" }).click();
    await blank.waitFor({ state: "hidden" });
    for (const [index, path] of paths.entries())
      assert.equal(
        readFileSync(join(scratch, path), "utf8"),
        originals[index] + "\r\n",
      );
  });
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
