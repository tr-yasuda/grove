const MAIN_SAMPLE_INTERVAL_MS = 20;
const RENDERER_CAPTURE_TIMEOUT_MS = 1000;

type Interval = { startMs: number; durationMs: number; partial?: 1 };
type Trial = {
  trial: number;
  startMs: number;
  shiftMs?: number;
  inputStartMs?: number;
  inputEndMs?: number;
  resultsMs?: number;
  endMs?: number;
};
type RendererTiming = {
  rendererObservationStartMs: number;
  frameGaps: Interval[];
  longTasks: Interval[] | null;
};

function longestOverlap(intervals: Interval[], startMs: number, endMs: number) {
  let longest: Interval | null = null;
  let longestOverlapMs = 0;
  for (const interval of intervals) {
    const overlapMs =
      Math.min(endMs, interval.startMs + interval.durationMs) -
      Math.max(startMs, interval.startMs);
    if (overlapMs > longestOverlapMs) {
      longest = interval;
      longestOverlapMs = overlapMs;
    }
  }
  return longest ?? 0;
}

export function startBusySearchTiming(
  evaluate: (expression: string) => Promise<unknown>,
) {
  async function evaluateRenderer(expression: string) {
    try {
      return await evaluate(expression);
    } catch {
      return undefined;
    }
  }
  void evaluateRenderer(`{
      const frameGaps = [];
      const rendererObservationStartMs = performance.now();
      let previousFrameMs = rendererObservationStartMs, frame;
      function measureFrame() {
        const now = performance.now();
        const gap = { startMs: previousFrameMs, durationMs: now - previousFrameMs };
        if (previousFrameMs === rendererObservationStartMs) gap.partial = 1;
        frameGaps.push(gap);
        previousFrameMs = now;
        frame = requestAnimationFrame(measureFrame);
      }
      frame = requestAnimationFrame(measureFrame);
      const longTasks = [];
      function recordLongTasks(entries) {
        for (const { startTime, duration } of entries) {
          longTasks.push({ startMs: startTime, durationMs: duration });
        }
      }
      const observer = PerformanceObserver.supportedEntryTypes.includes('longtask')
        ? new PerformanceObserver((entries) => recordLongTasks(entries.getEntries()))
        : undefined;
      observer?.observe({ type: 'longtask' });
      window.benchStopBusyTiming = () => {
        cancelAnimationFrame(frame);
        delete window.benchStopBusyTiming;
        frameGaps.push({
          startMs: previousFrameMs, durationMs: performance.now() - previousFrameMs, partial: 1,
        });
        if (observer) {
          recordLongTasks(observer.takeRecords());
          observer.disconnect();
        }
      };
      window.benchReadBusyTiming = () => {
        delete window.benchReadBusyTiming;
        const offset = performance.timeOrigin - ${performance.timeOrigin};
        const alignWithMain = (interval) => ({ ...interval, startMs: interval.startMs + offset });
        return {
          rendererObservationStartMs: rendererObservationStartMs + offset,
          frameGaps: frameGaps.map(alignWithMain),
          longTasks: observer ? longTasks.map(alignWithMain) : null,
        };
      };
    }`);

  const mainDelays: Interval[] = [];
  let nextSample = performance.now() + MAIN_SAMPLE_INTERVAL_MS;
  function sampleMain() {
    const now = performance.now();
    if (now > nextSample)
      mainDelays.push({ startMs: nextSample, durationMs: now - nextSample });
    nextSample = now + MAIN_SAMPLE_INTERVAL_MS;
  }
  const timer = setInterval(sampleMain, MAIN_SAMPLE_INTERVAL_MS);
  let rendererStop: Promise<unknown> | undefined;
  function stop() {
    if (!rendererStop) {
      clearInterval(timer);
      sampleMain();
      rendererStop = evaluateRenderer("window.benchStopBusyTiming?.()");
    }
    return rendererStop;
  }
  const trials: Trial[] = [];
  return {
    startTrial(trial: number): Trial {
      const timing = { trial, startMs: performance.now() };
      trials.push(timing);
      return timing;
    },
    stop,
    async finish() {
      const signal = AbortSignal.timeout(RENDERER_CAPTURE_TIMEOUT_MS);
      const timeout = new Promise<undefined>((resolve) => {
        signal.addEventListener("abort", () => resolve(undefined), {
          once: true,
        });
      });
      const renderer = (await Promise.race([
        stop().then(() => evaluateRenderer("window.benchReadBusyTiming?.()")),
        timeout,
      ])) as RendererTiming | undefined;
      function intervalsFor(startMs: number, endMs: number) {
        const observed =
          renderer && endMs > renderer.rendererObservationStartMs;
        return {
          mainDelay: longestOverlap(mainDelays, startMs, endMs),
          frameGap: observed
            ? longestOverlap(renderer.frameGaps, startMs, endMs)
            : null,
          longTask:
            observed && renderer.longTasks
              ? longestOverlap(renderer.longTasks, startMs, endMs)
              : null,
        };
      }
      return trials.map((trial) => {
        const endMs = trial.endMs ?? trial.startMs;
        const shiftMs = trial.shiftMs ?? endMs;
        const resultsMs = trial.resultsMs ?? endMs;
        return {
          ...trial,
          rendererObservationStartMs:
            renderer?.rendererObservationStartMs ?? null,
          beforeShift: intervalsFor(trial.startMs, shiftMs),
          search:
            trial.shiftMs === undefined
              ? null
              : intervalsFor(shiftMs, resultsMs),
          afterResults:
            trial.resultsMs === undefined
              ? null
              : intervalsFor(resultsMs, endMs),
        };
      });
    },
  };
}
