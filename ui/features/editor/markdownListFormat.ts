import { markdownMetadataEnd } from "../preview/markdownBlocks.ts";
import { createMarkdownList } from "./markdownListCreation.ts";
import { convertMarkdownList } from "./markdownListConversion.ts";

export type ListFormat = "bullet" | "ordered" | "task";
export function markdownListFormat(
  text: string,
  first: number,
  last: number,
  format: ListFormat,
) {
  const lines = text.split(/\r\n?|\n/);
  if (
    !Number.isInteger(first) ||
    !Number.isInteger(last) ||
    first < 1 ||
    last < first ||
    last > lines.length
  )
    throw Error("selection");
  if (first <= markdownMetadataEnd(lines)) throw Error("metadata");
  const source = lines.join("\n");
  const replacement =
    convertMarkdownList(source, first, last, format) ??
    createMarkdownList(source, first, last, format);
  const updated = replacement.split("\n");
  if (updated.length !== last - first + 1) throw Error("structure");
  return {
    items: updated.map((after, index) => ({
      line: first + index,
      before: lines[first + index - 1],
      after,
    })),
  };
}
