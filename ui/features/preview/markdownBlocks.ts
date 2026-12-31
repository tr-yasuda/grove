import { Marked, type Token, type Tokenizer } from "marked";
import { markdownMathExtension } from "./markdownMathTokens.ts";

export function markdownBlocks(
  source: string,
  mathEnabled = true,
  tokenizer?: Tokenizer,
) {
  const offsets: number[] = [];
  let topLevelTokens: Token[] | undefined;
  let previousOffset = 0;
  const markdown = new Marked();
  if (mathEnabled && source.includes("$"))
    markdown.use(markdownMathExtension());
  markdown.use({
    extensions: [
      {
        name: "groveMarkdownBlockOffsets",
        level: "block",
        tokenizer(remaining, tokens) {
          topLevelTokens ??= tokens;
          if (tokens !== topLevelTokens) return;
          // Marked may merge tokens or adjust raw text. Its remaining source gives the original offset.
          if (tokens.length > offsets.length) offsets.push(previousOffset);
          previousOffset = source.length - remaining.length;
        },
      },
    ],
  });
  const tokens = markdown.lexer(source, { ...markdown.defaults, tokenizer });
  if (tokens.length > offsets.length) offsets.push(previousOffset);
  return { tokens, offsets };
}

export function markdownMetadataEnd(lines: string[]) {
  // A leading YAML or TOML block must stay at byte zero for static site generators.
  const opening = lines[0].trimEnd();
  return opening === "---" || opening === "+++"
    ? lines.findIndex(
        (value, i) =>
          i > 0 &&
          (value.trimEnd() === opening ||
            (opening === "---" && value.trimEnd() === "...")),
      ) + 1
    : 0;
}
