// Keep the same Electron window and renderer alive across idle periods.
// Schedule two searches per minute so the final session remains Alpha.
const SEARCHES_PER_MINUTE = 2;
const MINUTE_MS = 60_000;
const MAX_SOAK_MINUTES = 8 * 60;
const WINDOW_OVERHEAD_MS = 5 * MINUTE_MS;
const DRIFT_ALLOWANCE = 0.1;
export function soakPlan(minutesText: string | undefined, extended: boolean) {
  const minutes = Number(minutesText ?? 0);
  if (
    !Number.isSafeInteger(minutes) ||
    minutes < 0 ||
    minutes > MAX_SOAK_MINUTES
  )
    throw Error("BENCH_MINUTES must be an integer between 0 and 480");
  const durationMs = minutes * MINUTE_MS;
  const smokeCycles = 30;
  const soakCycles = 120;
  const cycles = Math.max(
    extended ? soakCycles : smokeCycles,
    minutes * SEARCHES_PER_MINUTE,
  );
  return {
    durationMs,
    cycles,
    intervalMs: durationMs / cycles,
    timeoutMs:
      WINDOW_OVERHEAD_MS + Math.ceil(durationMs * (1 + DRIFT_ALLOWANCE)),
  };
}
