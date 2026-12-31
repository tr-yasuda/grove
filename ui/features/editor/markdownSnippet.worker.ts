import { markdownSnippetFence } from "./markdownSnippetFence.ts";
import { analyzeSnippet } from "./snippetLanguageService.ts";

export type SnippetRequest = { source: string; offset: number };
export type SnippetReply =
  | { issue: "outside" | "failed" }
  | ({ start: number; end: number; language: "js" | "ts" } & Awaited<
      ReturnType<typeof analyzeSnippet>
    >);

self.onmessage = async ({ data }: MessageEvent<SnippetRequest>) => {
  try {
    const fence = markdownSnippetFence(data.source, data.offset);
    if (!fence) {
      self.postMessage({ issue: "outside" } satisfies SnippetReply);
      return;
    }
    const { language, start, end, text, offset, sourceRange } = fence;
    const { suggestions, diagnostics } = await analyzeSnippet(
      language,
      text,
      offset ?? -1,
    );
    self.postMessage({
      language,
      start,
      end,
      suggestions: suggestions.map((item) => ({
        ...item,
        ...sourceRange(item.from, item.to),
      })),
      diagnostics: diagnostics.map((item) => ({
        ...item,
        ...sourceRange(item.from, item.to),
      })),
    } satisfies SnippetReply);
  } catch {
    self.postMessage({ issue: "failed" } satisfies SnippetReply);
  }
};
