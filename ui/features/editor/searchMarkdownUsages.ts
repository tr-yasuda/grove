import type {
  MarkdownUsageResult,
  MarkdownUsageQuery,
} from "./markdownUsageSearch.ts";
import type {
  UsageWorkerReply,
  UsageWorkerRequest,
} from "./markdownUsage.worker.ts";
import UsageWorker from "./markdownUsage.worker.ts?worker";

export async function searchMarkdownUsages(
  request: MarkdownUsageQuery,
  readDocument: (path: string, maxBytes: number) => Promise<string>,
  signal: AbortSignal,
): Promise<MarkdownUsageResult> {
  signal.throwIfAborted();
  const worker = new UsageWorker();
  return new Promise((resolve, reject) => {
    let finished = false;
    function send(message: UsageWorkerRequest) {
      if (finished) return;
      try {
        worker.postMessage(message);
      } catch {
        failed();
      }
    }
    // 極端な入れ子などで解析が応答しなくなった場合に打ち切る。
    const searchTimeoutMs = 15000;
    const timer = setTimeout(() => {
      finish();
      resolve({ kind: "timeout" });
    }, searchTimeoutMs);
    function finish() {
      clearTimeout(timer);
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
      reject(new Error("Could not search Markdown links"));
    }
    signal.addEventListener("abort", abort, { once: true });
    worker.onerror = failed;
    worker.onmessageerror = failed;
    worker.onmessage = async ({ data }: MessageEvent<UsageWorkerReply>) => {
      if (finished) return;
      if (data.kind === "results") {
        finish();
        resolve(data.results);
      } else if (data.kind === "failed") {
        failed();
      } else {
        if (
          request.localOnly ||
          !request.files.includes(data.path) ||
          !/\.(md|markdown)$/i.test(data.path)
        ) {
          failed();
          return;
        }
        let content: string | undefined;
        try {
          content = await readDocument(data.path, data.maxBytes);
        } catch {
          content = undefined;
        }
        send({ kind: "document", content });
      }
    };
    send({ kind: "search", ...request });
  });
}
