import assert from "node:assert/strict";
import { conflictStatus } from "../ui/features/sessions/conflictStatus.ts";
import { typecheckQuint, quintLines } from "./quintCli.ts";
import { replayConflictResolution } from "./conflictResolution.ts";
import { logger } from "../src/platform/logger.ts";

const spec = "specs/Conflicts.qnt";
typecheckQuint(spec);
const cases = (["clean", "conflict", "unknown"] as const).flatMap(
  (status, code) => [true, false].map((overlap) => ({ status, code, overlap })),
);
const outputs = quintLines(
  spec + "::Conflicts",
  ...cases.map(({ code, overlap }) => "verdict(" + code + ", " + overlap + ")"),
);
assert.equal(outputs.length, cases.length);
const labels = ["unknown", "conflict", "overlap", "separate"];
for (const [index, { status, overlap }] of cases.entries()) {
  assert.equal(conflictStatus(status, overlap), labels[Number(outputs[index])]);
}
logger.info("Git の判定3種と変更パス重複の有無による6通りの表示が一致");

await replayConflictResolution();
logger.info("実競合をステージできる条件と再試行を、10通りのモデル履歴で照合");
