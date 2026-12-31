// Each list adds a numbering definition. Bound these separately from
// paragraphs and runs to keep archive generation within an interactive memory budget.
const maxLists = 512;
const maxElements = 20_000;
// Word accepts at most 63 cells per row and nine numbering levels.
const maxColumns = 63;
const maxListDepth = 9;

export class WordCharacterError extends Error {}

// XML 1.0 excludes these code points. Packer would silently discard them.
export function checkWordCharacters(text: string) {
  for (const char of text) {
    const code = char.charCodeAt(0);
    if (
      (code < 32 && code !== 9 && code !== 10 && code !== 13) ||
      code === 0xfffe ||
      code === 0xffff ||
      (char.length === 1 && code >= 0xd800 && code <= 0xdfff)
    )
      throw new WordCharacterError();
  }
}

export class WordLimitError extends RangeError {
  constructor() {
    super("Word 用に文書を分割してください。");
  }
}

// The shared renderer escapes literal markup. Check before building the DOM and again after adding list paragraphs.
export function checkWordLimits(html: string) {
  let cells = 0;
  let depth = 0;
  let lists = 0;
  let elements = 0;
  for (const [, closing, tag] of html.matchAll(/<(\/?)([a-z0-9]+)\b/g)) {
    if (tag === "ol" || tag === "ul") {
      depth += closing ? -1 : 1;
      if (depth > maxListDepth) throw new WordLimitError();
    }
    if (closing) continue;
    if (++elements > maxElements) throw new WordLimitError();
    if ((tag === "ol" || tag === "ul") && ++lists > maxLists)
      throw new WordLimitError();
    if (tag === "tr") cells = 0;
    if ((tag === "th" || tag === "td") && ++cells > maxColumns)
      throw new WordLimitError();
  }
}
