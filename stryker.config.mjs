import { mutationTargets } from "./scripts/mutation-targets.ts";
if (process.env.FC_PATH !== undefined)
  throw Error("変異試験では反例一件に限定する FC_PATH を解除してください。");

// 同じ変異の有無で入力が変わると、偶然見つかった反例を検出に数えてしまう。
process.env.FC_SEED ??= "42";

export default {
  plugins: ["@stryker-mutator/vitest-runner"],
  testRunner: "vitest",
  vitest: { configFile: "vitest.mutation.config.ts", related: false },
  mutate: Object.keys(mutationTargets),
  ignorePatterns: [
    "**",
    "!src/**",
    "!ui/**",
    "!test/**",
    "!scripts/**",
    "!tsconfig*.json",
    "!package.json",
    "!vite.config.ts",
    "!vitest.mutation.config.ts",
  ],
  concurrency: 2,
  // 並行ビルド中は LSP の上限変更を検出する前に既定の5秒を使い切る。初回実測の処理時間約14秒を別に確保する。
  timeoutMS: 15_000,
  reporters: ["clear-text", "json", "html"],
};
