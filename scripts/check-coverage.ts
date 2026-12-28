import { globSync, readFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { z } from "zod";

// Vitest は変換に失敗したファイルを集計から外しても正常終了することがある。
const counts = z.object({
  total: z.number().int().nonnegative(),
  covered: z.number().int().nonnegative(),
});
const summary = z
  .record(z.string(), z.object({ lines: counts }))
  .parse(JSON.parse(readFileSync("coverage/coverage-summary.json", "utf8")));
const reported = new Map(
  Object.entries(summary).map(([file, result]) => [
    relative(".", file).split(sep).join("/"),
    result.lines,
  ]),
);
const sources = globSync(["src/**/*.{ts,cts}", "ui/**/*.{ts,tsx}"], {
  exclude: ["**/*.test.{ts,tsx}", "**/*.d.ts"],
});
if (!sources.length) throw Error("カバレッジの対象がありません。");
const gaps: string[] = [];
for (const file of sources) {
  const lines = reported.get(file.split(sep).join("/"));
  if (!lines) gaps.push(`未集計  ${file}`);
  else if (lines.total && !lines.covered) gaps.push(`未実行  ${file}`);
}
if (gaps.length) throw Error(gaps.join("\n"));
