import {
  findHtmlStyleMatches,
  type HtmlStyleMatches,
} from "./htmlStyleMatches.ts";

export type SearchStylesheets = {
  source: string;
  path: string;
  cursor: number;
};

export type HtmlStyleWorkerRequest =
  | (SearchStylesheets & { kind: "search" })
  | { kind: "stylesheet"; css?: string };

export type HtmlStyleWorkerReply =
  | { kind: "read"; path: string; maxBytes: number }
  | { kind: "results"; results: HtmlStyleMatches }
  | { kind: "failed" };

function send(reply: HtmlStyleWorkerReply) {
  self.postMessage(reply);
}

let deliverStylesheet: ((css?: string) => void) | undefined;

self.onmessage = ({ data }: MessageEvent<HtmlStyleWorkerRequest>) => {
  if (data.kind === "stylesheet") {
    const deliver = deliverStylesheet;
    deliverStylesheet = undefined;
    deliver?.(data.css);
    return;
  }
  const { source, path, cursor } = data;
  void findHtmlStyleMatches(
    source,
    path,
    cursor,
    (stylesheet, maxBytes) =>
      new Promise<string>((resolve, reject) => {
        deliverStylesheet = (css) => {
          if (css === undefined) reject(new Error("Stylesheet unavailable"));
          else resolve(css);
        };
        send({ kind: "read", path: stylesheet, maxBytes });
      }),
  ).then(
    (results) => send({ kind: "results", results }),
    () => send({ kind: "failed" }),
  );
};
