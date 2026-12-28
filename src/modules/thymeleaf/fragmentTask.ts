import { once } from "node:events";
import { Worker } from "node:worker_threads";
import type { ThymeleafFragmentResult } from "./fragmentNavigation.ts";

const TEMPLATE_SEARCH_DEADLINE_MS = 5_000;
const workerEntry = new URL(
  import.meta.url.endsWith(".ts")
    ? "./fragmentWorker.ts"
    : "./fragmentWorker.js",
  import.meta.url,
);

export type ThymeleafFragmentRequest = {
  cwd: string;
  session: string;
  path: string;
  version: string;
  line: number;
  column: number;
};

export async function searchThymeleafFragment(
  request: ThymeleafFragmentRequest,
  signal: AbortSignal,
): Promise<ThymeleafFragmentResult> {
  signal.throwIfAborted();
  let worker: Worker | undefined;
  let deadline: AbortSignal | undefined;
  try {
    worker = new Worker(workerEntry);
    deadline = AbortSignal.timeout(TEMPLATE_SEARCH_DEADLINE_MS);
    const waiting = AbortSignal.any([signal, deadline]);
    const result = Promise.race([
      once(worker, "message", { signal: waiting }).then(
        ([reply]) => reply as ThymeleafFragmentResult,
      ),
      once(worker, "exit", { signal: waiting }).then(
        () => ({ kind: "unreadable" }) as const,
      ),
    ]);
    worker.postMessage(request);
    return await result;
  } catch {
    signal.throwIfAborted();
    return { kind: deadline?.aborted ? "timeout" : "unreadable" };
  } finally {
    await worker?.terminate();
  }
}
