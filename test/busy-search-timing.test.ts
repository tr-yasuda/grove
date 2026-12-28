import { expect, test } from "vitest";
import { startBusySearchTiming } from "./performance/busySearchTiming.ts";

test("結果表示後の停止がShiftから結果表示までの停止を隠さない", async () => {
  const searchTask = { startMs: 120, durationMs: 120 };
  const closingTask = { startMs: 320, durationMs: 175 };
  const timing = startBusySearchTiming(async () => ({
    rendererObservationStartMs: 0,
    frameGaps: [],
    longTasks: [searchTask, closingTask],
  }));
  Object.assign(timing.startTrial(1), {
    startMs: 100,
    shiftMs: 110,
    resultsMs: 300,
    endMs: 500,
  });

  const [report] = await timing.finish();
  expect(report).toMatchObject({
    beforeShift: { longTask: 0 },
    search: { longTask: searchTask },
    afterResults: { longTask: closingTask },
  });
});

test("レンダラーの観測を開始する前の時間を停止なしと記録しない", async () => {
  const timing = startBusySearchTiming(async () => ({
    rendererObservationStartMs: 200,
    frameGaps: [{ startMs: 200, durationMs: 16 }],
    longTasks: null,
  }));
  Object.assign(timing.startTrial(1), {
    startMs: 100,
    shiftMs: 150,
    resultsMs: 300,
    endMs: 350,
  });

  const [report] = await timing.finish();
  expect(report).toMatchObject({
    rendererObservationStartMs: 200,
    beforeShift: { frameGap: null, longTask: null },
    search: { frameGap: { startMs: 200, durationMs: 16 } },
    afterResults: { frameGap: 0 },
  });
});

test("観測を止めてから記録を回収し、到達しなかった検索区間を区別する", async () => {
  const evaluated: string[] = [];
  const timing = startBusySearchTiming(async (expression) => {
    evaluated.push(expression);
    return undefined;
  });
  Object.assign(timing.startTrial(1), { startMs: 100, endMs: 200 });

  await timing.stop();
  expect(evaluated.slice(1)).toEqual(["window.benchStopBusyTiming?.()"]);
  const [report] = await timing.finish();
  expect(evaluated.slice(1)).toEqual([
    "window.benchStopBusyTiming?.()",
    "window.benchReadBusyTiming?.()",
  ]);
  expect(report).toMatchObject({
    rendererObservationStartMs: null,
    beforeShift: { frameGap: null, longTask: null },
    search: null,
    afterResults: null,
  });
});
