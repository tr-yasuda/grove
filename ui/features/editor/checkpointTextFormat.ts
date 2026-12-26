export function checkpointTextFormat(text: string) {
  const bom = text.startsWith("\uFEFF");
  const newlines = /\r\n|\r|\n/g;
  const first = newlines.exec(text)?.[0];
  if (first === undefined) return { bom, ending: undefined };
  for (let next = newlines.exec(text); next; next = newlines.exec(text)) {
    if (next[0] !== first) return { bom, ending: "mixed" as const };
  }
  const ending = first === "\r\n" ? "CRLF" : first === "\r" ? "CR" : "LF";
  return { bom, ending };
}
