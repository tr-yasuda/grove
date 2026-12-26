import assert from "node:assert/strict";
import {
  beginScan,
  finishScan,
  type Usage,
} from "../ui/features/sessions/worktreeScan.ts";
import { logger } from "../src/platform/logger.ts";
import { quint } from "./quintCli.ts";

const spec = "specs/Worktree.qnt";
quint("typecheck", spec);
quint(
  "run",
  spec,
  "--backend=typescript",
  "--invariant=safe",
  "--max-steps=30",
  "--max-samples=100",
  "--seed=42",
  "--verbosity=1",
);
const cases = [0, 1, 2].flatMap((state) =>
  [0, 1, 2, 3, 4].map((op) => ({ state, op })),
);
const outputs = quint(
  "repl",
  "-q",
  "--backend=typescript",
  "-r",
  spec + "::Worktree",
  ...cases.map(({ state, op }) => "advance(" + state + ", " + op + ")"),
)
  .trim()
  .split(/\r?\n/);
assert.equal(outputs.length, cases.length);
const usage: Usage = {
  usageKiB: 1,
  branch: "main",
  dirty: false,
  untracked: false,
  ignored: false,
  ahead: 0,
  lastActivity: null,
};
for (const [index, { state, op }] of cases.entries()) {
  const initial = beginScan(1, ["a", "b"]);
  const scan =
    state === 0
      ? initial
      : finishScan(initial, 1, "a", state === 1 ? usage : null);
  const next =
    op === 0
      ? beginScan(2, scan.ids)
      : finishScan(
          scan,
          op === 3 ? 0 : 1,
          op === 4 ? "b" : "a",
          op === 2 ? null : usage,
        );
  const result = next.results.get("a");
  assert.equal(
    String(result === undefined ? 0 : result === null ? 2 : 1),
    outputs[index],
  );
  if (op === 4) assert.equal(next.results.get("b"), usage);
}
logger.info(
  "作業ツリー一覧の再計測、失敗、古い応答、別セッションの応答を含む15遷移が一致",
);
