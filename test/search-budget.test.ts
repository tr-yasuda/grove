import { test } from "vitest";
import assert from "node:assert/strict";
import {
  summarizeSearch,
  summarizeWorkflow,
} from "./performance/searchBudget.ts";

test("検索30回のp95は時間の長い順で2番目の測定値になる", () => {
  const sample = [600, ...Array(28).fill(50), 300];
  assert.deepEqual(summarizeSearch(sample), {
    trials: 30,
    p95Ms: 300,
    limitMs: 300,
    passed: true,
  });
  assert.equal(sample[0], 600);
  sample[1] = 301;
  assert.equal(summarizeSearch(sample).passed, false);
});
test("不足や不正がある測定値では性能基準を満たしたと判定しない", () => {
  for (const invalid of [
    [],
    undefined,
    Array(29).fill(1),
    [...Array(30).fill(1), NaN],
    Array(30).fill(-2),
  ])
    assert.throws(() => summarizeSearch(invalid));
});

test("基準規模のリポジトリでは入力からの時間と画面を開く操作を含む時間の両方を判定する", () => {
  const typing = Array(30).fill(250);
  const opening = Array(30).fill(50);
  assert.equal(summarizeWorkflow(opening, typing, 9999).passed, false);
  assert.equal(summarizeWorkflow(opening, typing, 10000).passed, true);
  opening[1] = opening[2] = 51;
  const slow = summarizeWorkflow(opening, typing, 10000);
  assert.equal(slow.typing.passed, true);
  assert.equal(slow.workflow.p95Ms, 301);
  assert.equal(slow.passed, false);
  assert.throws(() => summarizeWorkflow([...opening, 50], typing, 10000));
});

import { soakPlan } from "./performance/soak.ts";
test("夜間の長時間試験では同じプロセスを使い、待ち時間に上限を設けてセッションを偶数回切り替える", () => {
  const overnight = soakPlan("480", true);
  assert.equal(overnight.cycles, 960);
  assert.equal(overnight.intervalMs, 30_000);
  assert.ok(overnight.timeoutMs > overnight.durationMs);
  assert.equal(soakPlan(undefined, true).cycles, 120);
  assert.equal(soakPlan("1", false).cycles, 30);
  assert.equal(soakPlan(undefined, false).intervalMs, 0);
  for (const invalid of ["481", "-1", "0.2", "invalid", "Infinity"])
    assert.throws(() => soakPlan(invalid, true));
});
