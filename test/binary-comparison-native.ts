import { createRequire } from "node:module";
import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { _electron } from "playwright";
import { withTestApp } from "./fixtures/closeTestApp.ts";
import { compareBinaryFiles } from "./fixtures/compareBinaryFiles.ts";
const executablePath: unknown = createRequire(import.meta.url)("electron");
if (typeof executablePath !== "string") throw Error("Electron が必要です。");
const profile = realpathSync(
  mkdtempSync(join(tmpdir(), "grove-byte-comparison-")),
);
try {
  const app = await _electron.launch({
    executablePath,
    args: [
      resolve(import.meta.dirname, ".."),
      "--user-data-dir=" + join(profile, "profile"),
      ...process.argv.slice(2),
    ],
    chromiumSandbox: true,
    timeout: 15000,
  });
  await withTestApp(app, async () => {
    const page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    await compareBinaryFiles(page, profile, "ja", true);
  });
} finally {
  rmSync(profile, { recursive: true, force: true });
}
