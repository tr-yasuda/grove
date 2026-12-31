import {
  findMarkdownUsages,
  type MarkdownUsageQuery,
  type MarkdownUsageResult,
} from "./markdownUsageSearch.ts";

export type UsageWorkerRequest =
  | (MarkdownUsageQuery & { kind: "search" })
  | { kind: "document"; content?: string };
export type UsageWorkerReply =
  | { kind: "read"; path: string; maxBytes: number }
  | { kind: "results"; results: MarkdownUsageResult }
  | { kind: "failed" };

function send(reply: UsageWorkerReply) {
  self.postMessage(reply);
}
let deliver: ((content?: string) => void) | undefined;
self.onmessage = ({ data }: MessageEvent<UsageWorkerRequest>) => {
  if (data.kind === "document") {
    const respond = deliver;
    deliver = undefined;
    respond?.(data.content);
    return;
  }
  void findMarkdownUsages(
    data,
    (path, maxBytes) =>
      new Promise<string>((resolve, reject) => {
        deliver = (content) => {
          if (content === undefined) reject(Error("Document unavailable"));
          else resolve(content);
        };
        send({ kind: "read", path, maxBytes });
      }),
  ).then(
    (results) => send({ kind: "results", results }),
    () => send({ kind: "failed" }),
  );
};
