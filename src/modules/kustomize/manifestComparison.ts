import { Worker } from "node:worker_threads";
import type { KustomizeResult } from "./contract.ts";

const COMPARISON_TIMEOUT_MS = 8_000;
const workerEntry = new URL(
  import.meta.url.endsWith(".ts")
    ? "./manifestWorker.ts"
    : "./manifestWorker.js",
  import.meta.url,
);

export function compareRenderedKustomizations(
  before: Buffer,
  after: Buffer,
  signal: AbortSignal,
): Promise<KustomizeResult> {
  if (signal.aborted) return Promise.resolve({ kind: "cancelled" });
  try {
    const worker = new Worker(workerEntry, { workerData: { before, after } });
    return new Promise((resolve) => {
      let result: KustomizeResult | undefined;
      function stop(kind: "cancelled" | "comparisonTimedOut") {
        result = { kind };
        void worker.terminate().catch(() => {});
      }
      const cancel = () => stop("cancelled");
      signal.addEventListener("abort", cancel, { once: true });
      const deadline = setTimeout(
        () => stop("comparisonTimedOut"),
        COMPARISON_TIMEOUT_MS,
      );
      worker.once("message", (response: KustomizeResult) => {
        result ??= response;
      });
      worker.once("error", () => {
        result ??= { kind: "comparisonUnavailable" };
      });
      worker.once("exit", () => {
        clearTimeout(deadline);
        signal.removeEventListener("abort", cancel);
        resolve(result ?? { kind: "comparisonUnavailable" });
      });
    });
  } catch {
    return Promise.resolve({ kind: "comparisonUnavailable" });
  }
}
