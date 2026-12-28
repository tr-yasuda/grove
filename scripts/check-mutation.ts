import { readFileSync } from "node:fs";
import { z } from "zod";
import { mutationTargets } from "./mutation-targets.ts";

const position = z.object({
  line: z.number().int().positive(),
  column: z.number().int().positive(),
});
const mutant = z.object({
  id: z.string().min(1),
  status: z.enum(["Killed", "Timeout", "Survived"]),
  location: z.object({ start: position }),
  replacement: z.string(),
});
const report = z
  .object({
    files: z.record(
      z.string(),
      z.object({
        source: z.string(),
        mutants: z.array(mutant),
      }),
    ),
  })
  .parse(JSON.parse(readFileSync("reports/mutation/mutation.json", "utf8")));

const targets = Object.entries(mutationTargets);
if (!targets.length || Object.keys(report.files).length !== targets.length)
  throw Error("変異試験の対象件数が一致しません。");

const regressions: string[] = [];
for (const [path, baseline] of targets) {
  const file = report.files[path];
  if (!file || file.source !== readFileSync(path, "utf8"))
    throw Error(`変異試験の対象が現在のソースと一致しません。 ${path}`);
  const reviewed = new Set(baseline.reviewed);
  const minimum = baseline.killed + baseline.reviewed.length;
  if (file.mutants.length < minimum)
    regressions.push(`${path} 変異数 ${file.mutants.length} < ${minimum}`);
  const ids = new Set(file.mutants.map(({ id }) => id));
  if (ids.size !== file.mutants.length)
    regressions.push(`${path} 変異の ID が重複しています。`);
  let killed = 0;
  for (const { status, location, replacement } of file.mutants) {
    if (status === "Killed") {
      killed++;
      continue;
    }
    const { line, column } = location.start;
    const key = `${status} ${line}:${column} ${replacement}`;
    if (!reviewed.delete(key)) regressions.push(`${path} ${key}`);
  }
  if (killed < baseline.killed)
    regressions.push(`${path} Killed ${killed} < ${baseline.killed}`);
}
if (regressions.length) throw Error(regressions.join("\n"));
