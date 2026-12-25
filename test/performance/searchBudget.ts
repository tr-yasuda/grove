// Measure the full sequential keyboard operation, including result presentation.
// Keep short warm-up and history-only probes separate from mixed-load trials.
const P95 = 0.95;
const MIN_MIXED_TRIALS = 30;
export const SEARCH_LIMIT_MS = 300;
export function summarizeSearch(samples: unknown) {
  if (
    !Array.isArray(samples) ||
    samples.length < MIN_MIXED_TRIALS ||
    samples.some((sample) => !Number.isFinite(sample) || sample <= 0)
  ) {
    throw Error("Expected at least 30 positive search latency measurements");
  }
  const sorted: number[] = samples.toSorted((left, right) => left - right);
  const p95Ms = sorted[Math.ceil(sorted.length * P95) - 1];
  return {
    trials: sorted.length,
    p95Ms,
    limitMs: SEARCH_LIMIT_MS,
    passed: p95Ms <= SEARCH_LIMIT_MS,
  };
}

export const REFERENCE_FILE_COUNT = 10_000;

// Pair by operation. Summing independently sorted percentiles would lose
// correlations between slow dialog opens and typing in that same dialog.
export function summarizeWorkflow(
  open: number[],
  typed: number[],
  files: number,
) {
  const typing = summarizeSearch(typed);
  summarizeSearch(open);
  if (open.length !== typed.length) throw Error("Unpaired search timings");
  const workflow = summarizeSearch(
    typed.map(
      (duration, index) => Math.round((duration + open[index]) * 10) / 10,
    ),
  );
  return {
    typing,
    workflow,
    passed: files >= REFERENCE_FILE_COUNT && typing.passed && workflow.passed,
  };
}
