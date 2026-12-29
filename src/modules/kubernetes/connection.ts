import { X509Certificate } from "node:crypto";
import { request } from "node:https";
import { KubernetesError, type KubernetesTarget } from "./contracts.ts";

export function serverBase(server: string) {
  const value = server.trim();
  const base = URL.parse(value);
  if (
    !base ||
    !/^https:\/\/[^/@?#\s\\%]+(?:\/[A-Za-z0-9._~/-]*)?$/i.test(value) ||
    /(?:^|\/)\.{1,2}(?:\/|$)/.test(value) ||
    base.port === "0"
  )
    throw new KubernetesError("target");
  return base.origin + base.pathname.replace(/\/+$/, "");
}

const PEM_BEGIN = "-----BEGIN CERTIFICATE-----";
const PEM_END = "-----END CERTIFICATE-----";

export function caCertificates(ca: string) {
  const value = ca.trim();
  if (!value) return undefined;
  const blocks = value.split(PEM_END);
  if (blocks.pop() !== "" || blocks.length === 0)
    throw new KubernetesError("certificate");
  return blocks.map((block) => {
    const [begin, ...encoded] = block.trim().split(/\r?\n/);
    if (begin !== PEM_BEGIN || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded.join("")))
      throw new KubernetesError("certificate");
    const certificate = [begin, ...encoded, PEM_END].join("\n");
    try {
      new X509Certificate(certificate);
    } catch {
      throw new KubernetesError("certificate");
    }
    return certificate;
  });
}

export function kubernetesGet(
  address: string,
  token: KubernetesTarget["token"],
  ca: string[] | undefined,
  signal: AbortSignal,
  accept: "application/json" | "text/plain",
  maxBytes: number,
): Promise<{ body: Buffer; clipped: boolean }> {
  return new Promise((resolve, reject) => {
    const call = request(
      address,
      {
        agent: false,
        rejectUnauthorized: true,
        ca,
        signal,
        headers: {
          accept,
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status !== 200) {
          response.destroy();
          reject(
            new KubernetesError(
              status >= 300 && status < 400
                ? "redirect"
                : status === 401
                  ? "authentication"
                  : status === 403
                    ? "permission"
                    : status === 404
                      ? "missing"
                      : status === 400
                        ? "unavailable"
                        : "http",
            ),
          );
          return;
        }
        const mediaType = response.headers["content-type"]
          ?.split(";")[0]
          ?.trim()
          .toLowerCase();
        if (accept === "text/plain" && mediaType !== "text/plain") {
          response.destroy();
          reject(new KubernetesError("logResponse"));
          return;
        }
        const chunks: Buffer[] = [];
        let length = 0;
        response.on("data", (chunk: Buffer) => {
          const bytesLeft = maxBytes - length;
          if (chunk.length > bytesLeft) {
            chunks.push(chunk.subarray(0, bytesLeft));
            resolve({ body: Buffer.concat(chunks, maxBytes), clipped: true });
            response.destroy();
            return;
          }
          length += chunk.length;
          chunks.push(chunk);
        });
        response.on("end", () =>
          resolve({ body: Buffer.concat(chunks, length), clipped: false }),
        );
        response.on("error", () => reject(new KubernetesError("connection")));
      },
    );
    call.on("error", () => reject(new KubernetesError("connection")));
    call.end();
  });
}
