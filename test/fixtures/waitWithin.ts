import { setTimeout as delay } from "node:timers/promises";

export async function waitWithin<T>(
  result: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
  signal?: AbortSignal,
): Promise<T> {
  const timer = new AbortController();
  const timerSignal = signal
    ? AbortSignal.any([signal, timer.signal])
    : timer.signal;
  try {
    return await Promise.race([
      result,
      delay(timeoutMs, undefined, { signal: timerSignal }).then(() => {
        throw new Error(timeoutMessage);
      }),
    ]);
  } finally {
    timer.abort();
  }
}
