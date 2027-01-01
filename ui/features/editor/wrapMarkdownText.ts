const markdownLineStart =
  /(?:[><|]|#{1,6}(?=\s|$)|=+(?=\s|$)|`{3}|~{3}|[-+*](?=\s|$)|[-*_]{2}|0{0,8}1[.)](?=\s|$))/y;
const wideCharacter =
  /[\u1100-\u115F\u2329\u232A\u2E80-\u303E\u3041-\uA4CF\uA960-\uA97C\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6B\uFF01-\uFF60\uFFE0-\uFFE6\u{17000}-\u{18DFF}\u{1B000}-\u{1B2FF}\u{20000}-\u{3FFFD}]/u;

type ProtectedRange = { start: number; end: number };

function endColumn(text: string, width: number, tabSize: number) {
  for (const character of text) {
    if (/\p{Mark}/u.test(character)) continue;
    if (character === "\t") width += tabSize - (width % tabSize);
    else width += wideCharacter.test(character) ? 2 : 1;
  }
  return width;
}

export function wrapMarkdownText(
  text: string,
  width: number,
  protectedRanges: readonly ProtectedRange[] = [],
  tabSize = 4,
): string {
  if (!Number.isInteger(width) || width < 10 || width > 240)
    throw Error("structure");

  const parts: string[] = [];
  let lineWidth = 0;
  let start = 0;
  let followsSeparator = false;
  function append(end: number) {
    const part = text.slice(start, end);
    const nextColumn = endColumn(
      part,
      lineWidth + Number(followsSeparator),
      tabSize,
    );
    if (followsSeparator) {
      if (nextColumn > width) {
        parts.push("\n");
        lineWidth = endColumn(part, 0, tabSize);
      } else {
        parts.push(" ");
        lineWidth = nextColumn;
      }
    } else lineWidth = nextColumn;
    parts.push(part);
  }

  let rangeIndex = 0;
  for (const separator of text.matchAll(/[ \n]/g)) {
    const index = separator.index;
    let range = protectedRanges[rangeIndex];
    while (range && range.end <= index) range = protectedRanges[++rangeIndex];
    const previous = text[index - 1] ?? "";
    const next = text[index + 1] ?? "";
    const newline = separator[0] === "\n";
    markdownLineStart.lastIndex = index + 1;
    const canWrap =
      !(range && range.start <= index) &&
      /\S/.test(previous) &&
      /\S/.test(next) &&
      previous !== "\\" &&
      (!newline || /^[\x21-\x7E]{2}$/.test(previous + next)) &&
      ((range?.start === index + 1 && (next === "*" || next === "_")) ||
        !markdownLineStart.test(text));
    const fixedLineBreak = newline && !canWrap;
    if (!canWrap && !fixedLineBreak) continue;

    append(index);
    start = index + 1;
    followsSeparator = !fixedLineBreak;
    if (fixedLineBreak) {
      parts.push("\n");
      lineWidth = 0;
    }
  }
  append(text.length);
  return parts.join("");
}
