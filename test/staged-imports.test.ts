import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

test.for([
  { source: 'export * from "widget";', missing: "widget" },
  { source: 'import("./missing.js");', missing: "./missing.js" },
  {
    source:
      'import { createRequire } from "node:module"; const require = createRequire(import.meta.url); require("widget");',
    missing: "widget",
  },
  {
    source: 'require("./main.js?unresolved");',
    missing: "./main.js?unresolved",
    commonJs: true,
  },
  { source: 'import("./main.js");', missing: undefined },
])(
  "配布版のワーカーから依存を解決する（$source）",
  ({ source, missing, commonJs }) => {
    const root = mkdtempSync(join(tmpdir(), "grove-staged-imports-"));
    try {
      const app = join(root, "app");
      const out = join(app, "out");
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, "main.js"), 'import "node:fs";');
      writeFileSync(join(out, "preload.cjs"), 'require("electron");');
      const dependency = join(root, "node_modules/widget");
      mkdirSync(dependency, { recursive: true });
      writeFileSync(join(dependency, "index.js"), "throw Error();");
      const worker = commonJs ? "worker.cjs" : "worker.js";
      writeFileSync(join(out, worker), source);
      const result = spawnSync(
        process.execPath,
        [
          "--experimental-import-meta-resolve",
          join(import.meta.dirname, "staged-imports.ts"),
          app,
        ],
        { encoding: "utf8" },
      );
      if (missing) {
        assert.equal(result.status, 1, result.stderr);
        assert(
          result.stderr.includes(
            `${worker} から ${missing} を配布物内で解決できません。`,
          ),
          result.stderr,
        );
      } else assert.equal(result.status, 0, result.stderr);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
