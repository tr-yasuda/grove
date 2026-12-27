export const EXCERPT_UTF16_LIMIT = 320;

export function matchExcerpt(text: string, position: number, length: number) {
  const start = Math.max(
    0,
    Math.min(
      position - Math.floor(EXCERPT_UTF16_LIMIT / 3),
      text.length - EXCERPT_UTF16_LIMIT,
    ),
  );
  const end = Math.min(text.length, start + EXCERPT_UTF16_LIMIT);
  const matchEnd = Math.min(position + length, end);
  return {
    before: `${start > 0 ? "…" : ""}${text.slice(start, position)}`,
    match: text.slice(position, matchEnd),
    after: `${text.slice(matchEnd, end)}${end < text.length ? "…" : ""}`,
  };
}
