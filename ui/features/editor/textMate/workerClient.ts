import TextMateWorker from "./textMate.worker.ts?worker";
import {
  TEXT_MATE_WORKER_TIMEOUT_MS,
  type TextMateRequest,
  type TextMateResult,
} from "./protocol.ts";

export function requestTextMate(
  request: TextMateRequest,
  signal: AbortSignal,
): Promise<TextMateResult> {
  if (signal.aborted) return Promise.resolve({ kind: "unavailable" });
  return new Promise((resolve) => {
    const worker = new TextMateWorker();
    const deadline = setTimeout(
      () => finish({ kind: "unavailable", reason: "timeout" }),
      TEXT_MATE_WORKER_TIMEOUT_MS,
    );
    function finish(result: TextMateResult) {
      clearTimeout(deadline);
      signal.removeEventListener("abort", cancel);
      worker.terminate();
      resolve(result);
    }
    function cancel() {
      finish({ kind: "unavailable" });
    }
    signal.addEventListener("abort", cancel, { once: true });
    worker.onmessage = ({ data }: MessageEvent<TextMateResult>) => finish(data);
    worker.onerror = cancel;
    worker.onmessageerror = cancel;
    try {
      worker.postMessage(request);
    } catch {
      cancel();
    }
  });
}
