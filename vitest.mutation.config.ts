import { defineConfig } from "vitest/config";
import base from "./vite.config.ts";

// StrykerJS 10.2 の testFiles はモジュール初期化時の変異を import 後に有効にする。
// https://github.com/stryker-mutator/stryker-js/issues/6144
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: [
      "ui/shared/crc32.test.ts",
      "ui/features/notebook/*.test.{ts,tsx}",
      "src/modules/lsp/frames*.test.ts",
      "src/modules/claude/auth.test.ts",
      "src/modules/codex/usage.test.ts",
      "src/modules/git/pathFields.property.test.ts",
      "src/modules/terminal/outputFlow*.test.ts",
      "src/modules/codex/framing.test.ts",
      "src/platform/jsonLines.test.ts",
      "ui/features/search/*.test.ts",
      "test/search.test.ts",
      "src/modules/github/delivery*.test.ts",
      "test/github.test.ts",
    ],
  },
});
