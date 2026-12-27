import base from "./stryker.config.mjs";

const replacement = process.env.GROVE_MUTATE_REPLACEMENT === "1";
const report = replacement ? "replacement" : "extended";

export default {
  ...base,
  dryRunTimeoutMinutes: 12,
  mutate: replacement
    ? ["src/modules/workspace/replacementPlan.ts"]
    : [
        "src/**/*.{ts,cts}",
        "ui/**/*.{ts,tsx}",
        "!**/*.test.{ts,tsx}",
        "!**/*.d.ts",
        // Inspector に関数本体だけを渡すため、Stryker の補助関数をデバッグ先で参照できない。
        "!src/modules/nodeRun/readerInNode.ts",
        // 100万件の置換を計測すると試験時間を超えるため、置換は生成試験と単独で変異を調べる。
        "!src/modules/workspace/replacementPlan.ts",
      ],
  ignorePatterns: [
    ...base.ignorePatterns,
    "!vitest.replacement.config.ts",
    "!specs/**",
    "!docs/**",
    "!pnpm-workspace.yaml",
    "!pnpm-lock.yaml",
    "!README.md",
  ],
  vitest: {
    ...base.vitest,
    configFile: replacement ? "vitest.replacement.config.ts" : "vite.config.ts",
    pool: "forks",
  },
  jsonReporter: { fileName: `reports/mutation/${report}.json` },
  htmlReporter: { fileName: `reports/mutation/${report}.html` },
};
