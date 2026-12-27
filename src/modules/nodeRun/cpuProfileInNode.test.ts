import type { Profiler } from "node:inspector";
import { expect, test } from "vitest";
import { topFrames } from "./cpuProfileInNode.ts";

test("記録されたサンプルの ID で件数を数え、複数の呼び出し経路の同じフレームを合算する", () => {
  const work = {
    functionName: "calculate",
    scriptId: "7",
    url: "file:///main.mjs",
    lineNumber: 1,
    columnNumber: 0,
  };
  const idle = {
    functionName: "(idle)",
    scriptId: "0",
    url: "",
    lineNumber: -1,
    columnNumber: -1,
  };
  const profile: Profiler.Profile = {
    startTime: 0,
    endTime: 5000,
    nodes: [
      { id: 1, callFrame: { ...idle, functionName: "(root)" }, hitCount: 0 },
      { id: 2, callFrame: work, hitCount: 1 },
      { id: 3, callFrame: work, hitCount: 1 },
      { id: 4, callFrame: idle, hitCount: 0 },
      { id: 5, callFrame: { ...work, functionName: "other" }, hitCount: 1 },
    ],
    samples: [2, 4, 3, 2, 4],
  };

  expect(topFrames(profile)).toEqual([
    { callFrame: work, samples: 3 },
    { callFrame: idle, samples: 2 },
  ]);
});
