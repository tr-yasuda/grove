import { request as connect, type IncomingMessage } from "node:http";
import type { Header, HttpRequest } from "./request.ts";

export const MAX_RESPONSE_BODY_BYTES = 256 * 1024;
const MAX_RESPONSE_HEADER_BYTES = 16 * 1024;
const HTTP_DEADLINE_MS = 10_000;
export const unsupportedResponseControls = /(?![\t\r\n])\p{Cc}/u;

type Response = {
  kind: "response";
  status: number;
  headers: Header[];
  body: string | null;
  truncated: boolean;
  source?: "mock";
};

export type HttpResult =
  | Response
  | { kind: "failed" }
  | { kind: "timedOut" }
  | { kind: "cancelled" }
  | { kind: "expired" }
  | { kind: "mockChanged" }
  | { kind: "busy" };

function readBody(
  response: IncomingMessage,
): Promise<Pick<Response, "body" | "truncated">> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    function finish(truncated: boolean) {
      const encoding = response.headers["content-encoding"];
      let body: string | null = null;
      if (!encoding || encoding.toLowerCase() === "identity") {
        try {
          const decoded = new TextDecoder("utf-8", {
            fatal: true,
            ignoreBOM: true,
          }).decode(Buffer.concat(chunks, size), { stream: truncated });
          if (!unsupportedResponseControls.test(decoded)) body = decoded;
        } catch {
          // HTTP representation data can be binary or use a different charset.
        }
      }
      resolve({ body, truncated });
    }
    response.on("data", (chunk: Buffer) => {
      const remaining = MAX_RESPONSE_BODY_BYTES - size;
      if (chunk.length > remaining) {
        chunks.push(chunk.subarray(0, remaining));
        size += remaining;
        finish(true);
        response.destroy();
      } else {
        chunks.push(chunk);
        size += chunk.length;
      }
    });
    response.on("error", reject);
    response.on("end", () => finish(false));
  });
}

export function loopbackEndpoint(url: URL) {
  return {
    hostname: url.hostname === "[::1]" ? "::1" : "127.0.0.1",
    port: Number(url.port || 80),
  };
}

export async function sendHttp(
  request: HttpRequest,
  signal: AbortSignal,
): Promise<HttpResult> {
  const deadline = AbortSignal.timeout(HTTP_DEADLINE_MS);
  try {
    const url = new URL(request.url);
    const content = Buffer.from(request.body);
    const outgoingHeaders = Object.fromEntries(request.headers);
    outgoingHeaders.Host = url.host;
    if (content.length > 0)
      outgoingHeaders["Content-Length"] = String(content.length);
    return await new Promise<HttpResult>((resolve, reject) => {
      const connection = connect(
        {
          ...loopbackEndpoint(url),
          // URL.search drops a bare "?", which can be part of the route.
          path: url.href.slice(url.origin.length),
          method: request.method,
          agent: false,
          headers: outgoingHeaders,
          maxHeaderSize: MAX_RESPONSE_HEADER_BYTES,
          signal: AbortSignal.any([signal, deadline]),
        },
        (response) => {
          const status = response.statusCode;
          if (!status) {
            response.destroy();
            reject(Error("HTTP status missing"));
            return;
          }
          const headers: Header[] = [];
          for (let index = 0; index < response.rawHeaders.length; index += 2)
            headers.push([
              response.rawHeaders[index],
              response.rawHeaders[index + 1],
            ]);
          void readBody(response).then(({ body, truncated }) => {
            resolve({ kind: "response", status, headers, body, truncated });
          }, reject);
        },
      );
      connection.on("error", reject);
      connection.on("upgrade", (_, socket) => {
        socket.destroy();
        reject(Error("HTTP upgrade unsupported"));
      });
      connection.end(content);
    });
  } catch {
    if (signal.aborted) return { kind: "cancelled" };
    return { kind: deadline.aborted ? "timedOut" : "failed" };
  }
}
