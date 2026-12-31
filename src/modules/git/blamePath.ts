import { utf8 } from "./validation.ts";

const pathEscapes: Readonly<Record<string, string>> = {
  a: "\x07",
  b: "\b",
  t: "\t",
  n: "\n",
  v: "\v",
  f: "\f",
  r: "\r",
  '"': '"',
  "\\": "\\",
};

export function blamePath(filename: string) {
  if (!filename.startsWith('"')) return filename;
  const escapedBytes = filename
    .slice(1, -1)
    .replace(/\\([0-7]{3}|[abtnvfr"\\])/g, (_match, escape: string) =>
      escape.length === 3
        ? String.fromCharCode(Number.parseInt(escape, 8))
        : pathEscapes[escape],
    );
  return utf8(Buffer.from(escapedBytes, "latin1"));
}
