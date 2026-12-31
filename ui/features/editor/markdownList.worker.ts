import {
  TableCellLimitError,
  TableParsingLimitError,
} from "../preview/markdownTableLimit.ts";
import { markdownListPlan } from "./markdownListPlan.ts";
import { markdownListFormat, type ListFormat } from "./markdownListFormat.ts";

export type ListRequest =
  | { text: string; line: number; last: number; format: ListFormat }
  | {
      text: string;
      line: number;
      style: "sequential" | "repeat";
      start?: number;
    };

export type ListReply =
  | {
      plan:
        | ReturnType<typeof markdownListPlan>
        | ReturnType<typeof markdownListFormat>;
    }
  | { issue: string };

self.onmessage = ({ data }: MessageEvent<ListRequest>) => {
  try {
    const plan =
      "format" in data
        ? markdownListFormat(data.text, data.line, data.last, data.format)
        : markdownListPlan(data.text, data.line, data.style, data.start);
    self.postMessage({ plan } satisfies ListReply);
  } catch (error) {
    self.postMessage({
      issue:
        error instanceof TableCellLimitError ||
        error instanceof TableParsingLimitError
          ? "table"
          : error instanceof Error
            ? error.message
            : "structure",
    } satisfies ListReply);
  }
};
