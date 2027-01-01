import assert from "node:assert/strict";
import { compareBinaryFiles } from "./fixtures/compareBinaryFiles.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";

const profile = mkdtempSync(join(tmpdir(), "grove-binary-comparison-"));
const service = new Service(join(profile, "sessions.sqlite"), () => {});
const browser = await launchChromium();

try {
  const errors: string[] = [];
  for (const locale of ["ja", "en"] as const) {
    const page = await browser.newPage({
      viewport:
        locale === "ja"
          ? { width: 1280, height: 800 }
          : { width: 390, height: 760 },
    });
    page.setDefaultTimeout(5000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.exposeFunction(
      "invoke",
      async (method: string, ...args: unknown[]) => {
        const operation: unknown =
          Object.hasOwn(service.api, method) &&
          Reflect.get(service.api, method);
        assert(typeof operation === "function", method);
        return Reflect.apply(operation, service.api, args);
      },
    );
    await page.addInitScript((language) => {
      localStorage.setItem("grove.locale", language);
      window.grove = {
        selectedBinaryVersion: async (file) => file.name,
        invoke: window.invoke,
        on: () => () => {},
      };
    }, locale);
    await page.goto(new URL("../dist/index.html", import.meta.url).href);

    await compareBinaryFiles(page, profile, locale, false);
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  rmSync(profile, { recursive: true, force: true });
}
