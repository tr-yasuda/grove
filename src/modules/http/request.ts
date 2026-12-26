import { validateHeaderName, validateHeaderValue } from "node:http";

export const MAX_HTTP_FILE_BYTES = 512 * 1024;
const MAX_REQUEST_HEADER_BYTES = 16 * 1024;
const MAX_REQUEST_BODY_BYTES = 256 * 1024;
const LOCAL_URL =
  /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?=[/?]|$)/i;
const METHODS = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)[\t ]+(\S+)$/;
const HEADER_WHITESPACE = /[\t ]/;
const SEPARATOR = /^###[\t ]|^###$/;
const RESERVED_HEADERS = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "upgrade",
  "expect",
  "proxy-authorization",
  "proxy-connection",
  "keep-alive",
  "te",
  "trailer",
]);

export type Header = [name: string, value: string];
export type HttpRequest = {
  line: number;
  method: string;
  url: string;
  headers: Header[];
  body: string;
};
export type RequestProblem =
  | "fileSize"
  | "requestLine"
  | "destination"
  | "header"
  | "headerSize"
  | "bodySize"
  | "unsupported";
export type HttpPreview =
  | { kind: "preview"; request: HttpRequest }
  | { kind: "invalid"; problem: RequestProblem };

export function requestAtLine(source: string, line: number): HttpPreview {
  if (Buffer.byteLength(source) > MAX_HTTP_FILE_BYTES)
    return { kind: "invalid", problem: "fileSize" };
  // Keep each original line ending so Unicode and CRLF request bodies are sent as shown.
  const lines = source.split(/(?<=\n)/);
  if (source.endsWith("\n")) lines.push("");
  const textAt = (index: number) => {
    const text = lines[index].replace(/\r?\n$/, "");
    return index === 0 ? text.replace(/^\uFEFF/, "") : text;
  };
  if (!Number.isSafeInteger(line) || line < 1 || line > lines.length)
    return { kind: "invalid", problem: "requestLine" };
  let start = line - 1;
  while (start > 0 && !SEPARATOR.test(textAt(start))) start--;
  if (SEPARATOR.test(textAt(start))) start++;
  let end = start;
  while (end < lines.length && !SEPARATOR.test(textAt(end))) end++;
  while (
    start < end &&
    /^(?:[\t ]*|[\t ]*#.*|[\t ]*\/\/.*)$/.test(textAt(start))
  )
    start++;
  const requestLine = start < end ? METHODS.exec(textAt(start).trim()) : null;
  if (!requestLine) return { kind: "invalid", problem: "requestLine" };
  const [, method, address] = requestLine;
  const url = URL.parse(address);
  if (
    !LOCAL_URL.test(address) ||
    /[#\\]|\p{Cc}/u.test(address) ||
    !url ||
    url.port === "0"
  )
    return { kind: "invalid", problem: "destination" };

  const headerNames = new Set<string>();
  const headers: Header[] = [];
  let headerBytes = 0;
  let bodyStart = start + 1;
  for (; bodyStart < end && !/^[\t ]*$/.test(textAt(bodyStart)); bodyStart++) {
    const header = textAt(bodyStart);
    headerBytes += Buffer.byteLength(header, "latin1") + "\r\n".length;
    if (headerBytes > MAX_REQUEST_HEADER_BYTES)
      return { kind: "invalid", problem: "headerSize" };
    const colon = header.indexOf(":");
    if (colon < 1) return { kind: "invalid", problem: "header" };
    const name = header.slice(0, colon);
    let valueStart = colon + 1;
    let valueEnd = header.length;
    while (valueStart < valueEnd && HEADER_WHITESPACE.test(header[valueStart]))
      valueStart++;
    while (
      valueEnd > valueStart &&
      HEADER_WHITESPACE.test(header[valueEnd - 1])
    )
      valueEnd--;
    const value = header.slice(valueStart, valueEnd);
    const key = name.toLowerCase();
    if (RESERVED_HEADERS.has(key) || headerNames.has(key))
      return { kind: "invalid", problem: "header" };
    try {
      validateHeaderName(name);
      validateHeaderValue(name, value);
    } catch {
      return { kind: "invalid", problem: "header" };
    }
    headerNames.add(key);
    headers.push([name, value]);
  }
  const rawBody = lines.slice(bodyStart + 1, end).join("");
  const body = end < lines.length ? rawBody.replace(/\r?\n$/, "") : rawBody;
  if (Buffer.byteLength(body) > MAX_REQUEST_BODY_BYTES)
    return { kind: "invalid", problem: "bodySize" };
  if (
    /{{/.test(lines.slice(start, end).join("")) ||
    /^[\t ]*(?:[<>](?:[>\t ]|\{%|$)|@\w+[\t ]*=)/m.test(body) ||
    (method === "HEAD" && body)
  )
    return { kind: "invalid", problem: "unsupported" };

  return {
    kind: "preview",
    request: { line: start + 1, method, url: url.href, headers, body },
  };
}
