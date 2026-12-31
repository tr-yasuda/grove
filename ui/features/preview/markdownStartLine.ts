import { parseDocument, isMap, isSeq } from "yaml";
import { markdownMetadataEnd } from "./markdownBlocks.ts";

export function markdownStartLine(lines: string[]) {
  const metadataEnd = markdownMetadataEnd(lines);
  if (
    metadataEnd === 0 ||
    lines[0].trimEnd() !== "---" ||
    lines[metadataEnd - 1].trimEnd() !== "---"
  )
    return metadataEnd;

  // 冒頭の水平線に続く通常の見出しやコード例を YAML の設定として隠さない。
  const document = parseDocument(lines.slice(1, metadataEnd - 1).join("\n"), {
    prettyErrors: false,
  });
  return !document.errors.length &&
    (isMap(document.contents) || isSeq(document.contents))
    ? metadataEnd
    : 0;
}
