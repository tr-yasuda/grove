import type { HtmlStyleMatches } from "./htmlStyleMatches.ts";
import type {
  HtmlStyleWorkerReply,
  HtmlStyleWorkerRequest,
  SearchStylesheets,
} from "./htmlStyleMatches.worker.ts";
import HtmlStyleWorker from "./htmlStyleMatches.worker.ts?worker";

export async function searchHtmlStyles(
  request: SearchStylesheets,
  readStylesheet: (path: string, maxBytes: number) => Promise<string>,
  signal: AbortSignal,
): Promise<HtmlStyleMatches> {
  signal.throwIfAborted();
  const worker = new HtmlStyleWorker();
  return new Promise((resolve, reject) => {
    let finished = false;
    function send(message: HtmlStyleWorkerRequest) {
      if (finished) return;
      try {
        worker.postMessage(message);
      } catch {
        failed();
      }
    }
    function finish() {
      finished = true;
      signal.removeEventListener("abort", abort);
      worker.terminate();
    }
    function abort() {
      finish();
      reject(signal.reason);
    }
    function failed() {
      if (finished) return;
      finish();
      reject(new Error("Could not search HTML styles"));
    }
    signal.addEventListener("abort", abort, { once: true });
    worker.onerror = failed;
    worker.onmessageerror = failed;
    worker.onmessage = async ({ data }: MessageEvent<HtmlStyleWorkerReply>) => {
      if (finished) return;
      if (data.kind === "results") {
        finish();
        resolve(data.results);
      } else if (data.kind === "failed") {
        failed();
      } else {
        let css: string | undefined;
        try {
          css = await readStylesheet(data.path, data.maxBytes);
        } catch {
          css = undefined;
        }
        send({ kind: "stylesheet", css });
      }
    };
    send({ kind: "search", ...request });
  });
}
