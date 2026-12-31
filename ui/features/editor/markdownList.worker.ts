import {
  TableCellLimitError,
  TableParsingLimitError,
} from "../preview/markdownTableLimit.ts";
import { markdownListPlan } from "./markdownListPlan.ts";

export type ListRequest = {
  text: string;
  line: number;
  style: "sequential" | "repeat";
  start?: number;
};

export type ListReply =
  | { plan: ReturnType<typeof markdownListPlan> }
  | { issue: string };

self.onmessage = ({ data }: MessageEvent<ListRequest>) => {
  try {
    const plan = markdownListPlan(data.text, data.line, data.style, data.start);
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
