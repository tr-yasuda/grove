import base from "./stryker.config.mjs";
export default {
  ...base,
  dryRunTimeoutMinutes: 12,
  mutate: [
    "src/**/*.{ts,cts}",
    "ui/**/*.{ts,tsx}",
    "!**/*.test.{ts,tsx}",
    "!**/*.d.ts",
    // Inspector に関数本体だけを渡すため、Stryker の補助関数をデバッグ先で参照できない。
    "!src/modules/nodeRun/readerInNode.ts",
  ],
  ignorePatterns: [
    ...base.ignorePatterns,
    "!specs/**",
    "!docs/**",
    "!pnpm-workspace.yaml",
    "!pnpm-lock.yaml",
    "!README.md",
  ],
  vitest: { ...base.vitest, configFile: "vite.config.ts", pool: "forks" },
  jsonReporter: { fileName: "reports/mutation/extended.json" },
  htmlReporter: { fileName: "reports/mutation/extended.html" },
};
