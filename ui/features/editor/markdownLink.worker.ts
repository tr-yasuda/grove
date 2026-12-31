import {
  markdownLinkSuggestions,
  type LinkRequest,
  type LinkSuggestions,
} from "./markdownLinkSuggestions.ts";

export type LinkReply =
  | { kind: "read"; path: string }
  | { kind: "done"; result?: LinkSuggestions };
function readDocument(path: string) {
  return new Promise<string>((resolve, reject) => {
    self.onmessage = ({ data }: MessageEvent<string | undefined>) => {
      if (typeof data === "string") resolve(data);
      else reject(new Error("Linked file unavailable"));
    };
    self.postMessage({ kind: "read", path } satisfies LinkReply);
  });
}
self.onmessage = async ({ data }: MessageEvent<LinkRequest>) => {
  try {
    const result = await markdownLinkSuggestions(data, readDocument);
    self.postMessage({ kind: "done", result } satisfies LinkReply);
  } catch {
    self.postMessage({ kind: "done" } satisfies LinkReply);
  }
};
