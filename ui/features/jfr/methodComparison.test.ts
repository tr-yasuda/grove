import { expect, test } from "vitest";
import { compareJfrMethods } from "./methodComparison.ts";

const run = { name: "app.Task.run", descriptor: "()V" };
const overloaded = { ...run, descriptor: "(I)V" };
const retired = { name: "app.Task.retired", descriptor: "()V" };
const added = { name: "app.Task.added", descriptor: "()V" };

test("全メソッドの和集合を JVM 記述子で照合し、構成比の絶対差が大きい順に並べる", () => {
  const helpers = Array.from({ length: 35 }, (_value, i) => ({
    name: `app.Task.helper${i}`,
    descriptor: "()V",
    self: 1,
    inclusive: 1,
  }));
  const baseline = {
    samples: 100,
    missingStacks: 3,
    methods: [
      { ...run, self: 40, inclusive: 50 },
      { ...retired, self: 10, inclusive: 10 },
      ...helpers,
      { ...overloaded, self: 0, inclusive: 20 },
    ],
  };
  const comparison = {
    samples: 200,
    missingStacks: 8,
    methods: [
      { ...run, self: 60, inclusive: 120 },
      { ...added, self: 70, inclusive: 80 },
      ...helpers.map((helper) => ({ ...helper, self: 2, inclusive: 2 })),
      { ...overloaded, self: 10, inclusive: 10 },
    ],
  };
  const self = compareJfrMethods(baseline, comparison, "self");
  expect(self).toHaveLength(39);
  expect(self?.slice(0, 4)).toEqual([
    { ...added, baselineCount: null, comparisonCount: 70, shareChange: 0.35 },
    { ...run, baselineCount: 40, comparisonCount: 60, shareChange: -0.1 },
    { ...retired, baselineCount: 10, comparisonCount: null, shareChange: -0.1 },
    { ...overloaded, baselineCount: 0, comparisonCount: 10, shareChange: 0.05 },
  ]);
  expect(self?.at(-1)).toEqual({
    name: "app.Task.helper34",
    descriptor: "()V",
    baselineCount: 1,
    comparisonCount: 2,
    shareChange: 0,
  });

  const inclusive = compareJfrMethods(baseline, comparison, "inclusive");
  expect(inclusive?.slice(0, 4)).toEqual([
    { ...added, baselineCount: null, comparisonCount: 80, shareChange: 0.4 },
    {
      ...overloaded,
      baselineCount: 20,
      comparisonCount: 10,
      shareChange: -0.15,
    },
    { ...run, baselineCount: 50, comparisonCount: 120, shareChange: 0.1 },
    { ...retired, baselineCount: 10, comparisonCount: null, shareChange: -0.1 },
  ]);
});

test("両記録で実行サンプルの採取と Java スタックを確認できるときに比較する", () => {
  const valid = {
    samples: 11,
    missingStacks: 10,
    methods: [{ ...run, self: 1, inclusive: 1 }],
  };
  const empty = { samples: 0, missingStacks: 0, methods: [] };
  const unreadable = { samples: 10, missingStacks: 10, methods: [] };
  for (const recording of [empty, unreadable]) {
    expect(compareJfrMethods(recording, valid, "self")).toBeUndefined();
    expect(compareJfrMethods(valid, recording, "inclusive")).toBeUndefined();
  }
  expect(compareJfrMethods(valid, valid, "self")).toEqual([
    { ...run, baselineCount: 1, comparisonCount: 1, shareChange: 0 },
  ]);
});
