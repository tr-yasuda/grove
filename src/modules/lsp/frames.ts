const MAX_HEADER_BYTES = 4 * 1024;
// A 1 MiB source may expand to 6 MiB in JSON when escaped.
export const MAX_LSP_FRAME_BYTES = 7 * 1024 * 1024;
const separator = Buffer.from("\r\n\r\n");

export function encodeLspFrame(message: object) {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
  if (body.length > MAX_LSP_FRAME_BYTES) throw Error("LSP frame too large");
  return Buffer.concat([
    Buffer.from(`Content-Length: ${body.length}\r\n\r\n`),
    body,
  ]);
}

export class LspFrames {
  private header = Buffer.alloc(0);
  private body?: Buffer;
  private received = 0;
  private readonly decode = new TextDecoder("utf-8", { fatal: true });

  push(chunk: Buffer, message: (value: unknown) => void) {
    let offset = 0;
    while (offset < chunk.length) {
      if (!this.body) {
        const inspected = chunk.subarray(
          offset,
          offset + MAX_HEADER_BYTES - this.header.length,
        );
        const prefix = Buffer.concat([this.header, inspected]);
        const boundary = prefix.indexOf(separator);
        if (boundary === -1) {
          if (prefix.length >= MAX_HEADER_BYTES)
            throw Error("LSP header too large");
          this.header = prefix;
          return;
        }
        const headers = prefix
          .subarray(0, boundary)
          .toString("latin1")
          .split("\r\n");
        const lengths = headers.filter((line) =>
          /^Content-Length:/i.test(line),
        );
        const length = lengths[0]?.match(/^Content-Length: ([0-9]+)$/i)?.[1];
        if (lengths.length !== 1 || !length || Number(length) < 1)
          throw Error("Invalid LSP content length");
        if (Number(length) > MAX_LSP_FRAME_BYTES)
          throw new LspFrameTooLarge("Invalid LSP content length");
        const contentTypes = headers.filter((line) =>
          /^Content-Type:/i.test(line),
        );
        if (
          contentTypes.length > 1 ||
          contentTypes.some((line) => {
            const charset = line.match(/;\s*charset="?([^;\s"]+)/i)?.[1];
            return charset !== undefined && !/^utf-?8$/i.test(charset);
          })
        )
          throw Error("Unsupported LSP encoding");
        offset += boundary + separator.length - this.header.length;
        this.header = Buffer.alloc(0);
        this.body = Buffer.alloc(Number(length));
      }
      const count = Math.min(
        this.body.length - this.received,
        chunk.length - offset,
      );
      chunk.copy(this.body, this.received, offset, offset + count);
      this.received += count;
      offset += count;
      if (this.received === this.body.length) {
        const body = this.body;
        this.body = undefined;
        this.received = 0;
        message(JSON.parse(this.decode.decode(body)));
      }
    }
  }
}

export class LspFrameTooLarge extends Error {}
