import {
  TableCellLimitError,
  TableParsingLimitError,
} from "../preview/markdownTableLimit.ts";
import { markdownHeadingLevel } from "./markdownHeadingLevel.ts";

export type HeadingRequest = {
  text: string;
  first: number;
  last: number;
  level: number;
};

export type HeadingReply =
  | { plan: ReturnType<typeof markdownHeadingLevel> }
  | { issue: string };

self.onmessage = ({ data }: MessageEvent<HeadingRequest>) => {
  try {
    const plan = markdownHeadingLevel(
      data.text,
      data.first,
      data.last,
      data.level,
    );
    self.postMessage({ plan } satisfies HeadingReply);
  } catch (error) {
    self.postMessage({
      issue:
        error instanceof TableCellLimitError ||
        error instanceof TableParsingLimitError
          ? "table"
          : error instanceof Error
            ? error.message
            : "structure",
    } satisfies HeadingReply);
  }
};
