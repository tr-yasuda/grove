import {
  markdownInlineFormat,
  type InlineFormat,
} from "./markdownInlineFormat.ts";
export type FormatRequest = {
  source: string;
  start: number;
  end: number;
  format: InlineFormat;
};
export type FormatReply =
  | { edit: ReturnType<typeof markdownInlineFormat> }
  | { issue: string };

self.onmessage = ({ data }: MessageEvent<FormatRequest>) => {
  try {
    const edit = markdownInlineFormat(
      data.source,
      data.start,
      data.end,
      data.format,
    );
    self.postMessage({ edit } satisfies FormatReply);
  } catch (error) {
    const issue = error instanceof Error ? error.message : "structure";
    self.postMessage({ issue } satisfies FormatReply);
  }
};
