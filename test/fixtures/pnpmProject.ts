import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Use the same cached version as CI without another version pin to maintain.
const groveManifest = JSON.parse(
  readFileSync(join(import.meta.dirname, "../..", "package.json"), "utf8"),
);
export const pinnedPnpm: string = groveManifest.packageManager;
assert.match(pinnedPnpm, /^pnpm@.*\+sha512\./);
