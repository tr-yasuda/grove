import assert from "node:assert/strict";
import { conflictStatus } from "../ui/features/sessions/conflictStatus.ts";
import { quint } from "./quintCli.ts";
import { logger } from "../src/platform/logger.ts";

const spec = "specs/Conflicts.qnt";
quint("typecheck", spec);
const cases = (["clean", "conflict", "unknown"] as const).flatMap(
  (status, code) => [true, false].map((overlap) => ({ status, code, overlap })),
);
const outputs = quint(
  "repl",
  "-q",
  "--backend=typescript",
  "-r",
  spec + "::Conflicts",
  ...cases.map(({ code, overlap }) => "verdict(" + code + ", " + overlap + ")"),
)
  .trim()
  .split(/\r?\n/);
assert.equal(outputs.length, cases.length);
const labels = ["unknown", "conflict", "overlap", "separate"];
for (const [index, { status, overlap }] of cases.entries()) {
  assert.equal(conflictStatus(status, overlap), labels[Number(outputs[index])]);
}
logger.info("Git の判定3種と変更パス重複の有無による6通りの表示が一致");
