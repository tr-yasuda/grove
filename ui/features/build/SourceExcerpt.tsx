// Keep a narrow activity column readable, including for minified files.
const CONTEXT_LINES = 2;
const MAX_LINE_CHARS = 320;
export function sourceExcerpt(text: string, line: number) {
  const source = text.replace(/\r\n?/g, "\n");
  const rows = [];
  let start = 0;
  for (
    let number = 1;
    start <= source.length && number <= line + CONTEXT_LINES;
    number++
  ) {
    const newline = source.indexOf("\n", start);
    const end = newline < 0 ? source.length : newline;
    if (number >= line - CONTEXT_LINES)
      rows.push({
        number,
        text:
          source.slice(start, Math.min(end, start + MAX_LINE_CHARS)) +
          (end - start > MAX_LINE_CHARS ? "…" : ""),
      });
    start = end + 1;
  }
  return rows.some((row) => row.number === line) ? rows : undefined;
}
export function SourceExcerpt({
  rows,
  line,
  className,
}: {
  rows: NonNullable<ReturnType<typeof sourceExcerpt>>;
  line: number;
  className?: string;
}) {
  return (
    <pre className={className}>
      {rows.map(({ number, text }) =>
        number === line ? (
          <mark className="bg-[#234d39] text-white" key={number}>
            {number} {text}
            {"\n"}
          </mark>
        ) : (
          <span key={number}>
            {number} {text}
            {"\n"}
          </span>
        ),
      )}
    </pre>
  );
}
