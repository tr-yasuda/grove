import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Use the same cached version as CI without another version pin to maintain.
const groveManifest = JSON.parse(
  readFileSync(join(import.meta.dirname, "../..", "package.json"), "utf8"),
);
export const pinnedPnpm: string = groveManifest.packageManager;
assert.match(pinnedPnpm, /^pnpm@.*\+sha512\./);

// pnpm 12 は依存のないプロジェクトでも、先頭の YAML 文書がないと
// オフライン実行前に pnpm 自身のメタデータをレジストリから解決しようとする。
const lock = readFileSync(
  join(import.meta.dirname, "../..", "pnpm-lock.yaml"),
  "utf8",
);
const applicationLock = lock.search(/\n---\r?\n/);
assert(applicationLock > 0);
export const pnpmManagerLock = lock.slice(0, applicationLock + 1);
