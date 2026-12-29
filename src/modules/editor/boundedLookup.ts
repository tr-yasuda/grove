import { Worker } from "node:worker_threads";

type LookupFailure = { status: "timeout" | "unreadable" };

export async function runBoundedLookup<Result>(
  workerEntry: URL,
  request: unknown,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Result | LookupFailure> {
  try {
    if (signal?.aborted) return { status: "unreadable" };
    const worker = new Worker(workerEntry, { workerData: request });
    return await new Promise((done) => {
      const deadline = setTimeout(() => {
        stop({ status: "timeout" });
      }, timeoutMs);
      function finish(result: Result | LookupFailure) {
        clearTimeout(deadline);
        signal?.removeEventListener("abort", abort);
        done(result);
      }
      function stop(result: LookupFailure) {
        finish(result);
        void worker.terminate().catch(() => {});
      }
      function abort() {
        stop({ status: "unreadable" });
      }
      signal?.addEventListener("abort", abort, { once: true });
      worker.once("message", finish);
      worker.once("error", () => finish({ status: "unreadable" }));
      worker.once("exit", () => finish({ status: "unreadable" }));
    });
  } catch {
    return { status: "unreadable" };
  }
}
