import { isUtf8 } from "node:buffer";

type PathField = string | { escaped: string };

export function pathFields(data: Buffer): PathField[] {
  if (data.length === 0) return [];
  if (data.at(-1) !== 0) throw Error("Git のパス一覧が途中で途切れました。");
  if (isUtf8(data))
    return data.toString("utf8", 0, data.length - 1).split("\0");

  const fields: PathField[] = [];
  for (let start = 0; start < data.length;) {
    const end = data.indexOf(0, start);
    const bytes = data.subarray(start, end);
    fields.push(
      isUtf8(bytes) ? bytes.toString() : { escaped: escapePathBytes(bytes) },
    );
    start = end + 1;
  }
  return fields;
}

function escapePathBytes(bytes: Buffer) {
  return bytes
    .toString("latin1")
    .replace(
      /[^ -~]|\\/g,
      (byte) => "\\x" + byte.charCodeAt(0).toString(16).padStart(2, "0"),
    );
}
