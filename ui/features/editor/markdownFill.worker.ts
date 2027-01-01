import { markdownFillParagraph } from "./markdownFillParagraph.ts";
import {
  TableCellLimitError,
  TableParsingLimitError,
} from "../preview/markdownTableLimit.ts";
export type FillRequest = {
  text: string;
  line: number;
  width: number;
  tabSize: number;
};
export type FillReply =
  | { plan: ReturnType<typeof markdownFillParagraph> }
  | { issue: "structure" | "limit" };
self.onmessage = ({ data }: MessageEvent<FillRequest>) => {
  try {
    self.postMessage({
      plan: markdownFillParagraph(
        data.text,
        data.line,
        data.width,
        data.tabSize,
      ),
    } satisfies FillReply);
  } catch (error) {
    self.postMessage({
      issue:
        error instanceof TableCellLimitError ||
        error instanceof TableParsingLimitError
          ? "limit"
          : "structure",
    } satisfies FillReply);
  }
};
