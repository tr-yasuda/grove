import { markdownInsertLink } from "./markdownInsertLink.ts";
import {
  markdownInlineFormat,
  type InlineFormat,
} from "./markdownInlineFormat.ts";
export type LinkInput = {
  format: "link";
  label: string;
  destination: string;
  title: string;
};
export type FormatRequest = {
  source: string;
  start: number;
  end: number;
} & ({ format: InlineFormat } | LinkInput);
export type FormatReply =
  | { edit: ReturnType<typeof markdownInlineFormat> }
  | { issue: string };

self.onmessage = ({ data }: MessageEvent<FormatRequest>) => {
  try {
    const edit =
      data.format === "link"
        ? markdownInsertLink(
            data.source,
            data.start,
            data.end,
            data.label,
            data.destination,
            data.title,
          )
        : markdownInlineFormat(data.source, data.start, data.end, data.format);
    self.postMessage({ edit } satisfies FormatReply);
  } catch (error) {
    const issue = error instanceof Error ? error.message : "structure";
    self.postMessage({ issue } satisfies FormatReply);
  }
};
