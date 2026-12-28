import { useEffect, useEffectEvent } from "react";

export function useDesktopOpen(
  sessionsLoaded: boolean,
  takeRequest: (signal: AbortSignal) => Promise<boolean>,
  reportFailure: () => void,
) {
  const take = useEffectEvent(takeRequest);
  const report = useEffectEvent(reportFailure);
  useEffect(() => {
    if (!sessionsLoaded || !window.grove.onDesktopOpen) return;
    const lifetime = new AbortController();
    let draining = false;
    let notified = false;
    async function drain() {
      notified = true;
      if (draining) return;
      draining = true;
      try {
        while (notified && !lifetime.signal.aborted) {
          notified = false;
          let pending = true;
          while (pending && !lifetime.signal.aborted) {
            pending = await take(lifetime.signal);
          }
        }
      } catch {
        if (!lifetime.signal.aborted) report();
      } finally {
        draining = false;
      }
    }
    const unsubscribe = window.grove.onDesktopOpen(() => void drain());
    void drain();
    return () => {
      lifetime.abort();
      unsubscribe();
    };
  }, [sessionsLoaded]);
}
