import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { fc, test } from "@fast-check/vitest";
import { expect } from "vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import { encodeLspFrame, LspFrames } from "./frames.ts";

const result = fc.record({
  id: fc.nat(),
  result: fc.string({ unit: "binary", maxLength: 40 }),
});
const headers = fc.record({
  lengthName: fc.constantFrom(
    "Content-Length",
    "content-length",
    "CONTENT-LENGTH",
  ),
  contentType: fc.constantFrom(
    "",
    'Content-Type: application/vscode-jsonrpc; charset="UTF-8"\r\n',
    "content-type: application/vscode-jsonrpc; charset=utf8\r\n",
    "Content-Type: application/vscode-jsonrpc\r\n",
  ),
});

test.prop(
  [
    fc.array(fc.tuple(result, headers), { minLength: 1, maxLength: 8 }),
    fc.array(fc.nat(), { minLength: 1, maxLength: 50 }),
  ],
  propertySettings(100),
)(
  "受信済みの本文が宣言した UTF-8 バイト数に達した順に通知する",
  (entries, cuts) => {
    const ends: number[] = [];
    const expected = entries.map(([value]) => ({ jsonrpc: "2.0", ...value }));
    let total = 0;
    const encoder = new TextEncoder();
    const incoming = Buffer.concat(
      entries.map(([, header], index) => {
        const json = JSON.stringify(expected[index]);
        const length = encoder.encode(json).byteLength;
        const bytes = Buffer.from(
          `${header.contentType}${header.lengthName}: ${length}\r\n\r\n${json}`,
        );
        total += bytes.length;
        ends.push(total);
        return bytes;
      }),
    );
    const offsets = new Set(cuts.map((cut) => cut % incoming.length));
    for (const end of ends) offsets.add(end - 1);
    offsets.add(incoming.length);

    const frames = new LspFrames();
    const seen: unknown[] = [];
    let start = 0;
    for (const end of [...offsets].sort((left, right) => left - right)) {
      frames.push(incoming.subarray(start, end), (message) =>
        seen.push(message),
      );
      expect(seen).toEqual(
        expected.slice(0, ends.filter((limit) => limit <= end).length),
      );
      start = end;
    }
  },
);

test.prop([result], propertySettings(100))(
  "送信ヘッダーの長さと本文は UTF-8 の JSON-RPC 応答として読める",
  (value) => {
    const encoded = encodeLspFrame(value);
    const separator = encoded.indexOf("\r\n\r\n");
    expect(separator).toBeGreaterThan(0);
    const header = encoded.subarray(0, separator).toString("ascii");
    const body = encoded.subarray(separator + 4);
    expect(header).toBe(`Content-Length: ${body.byteLength}`);
    expect(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)),
    ).toEqual({
      jsonrpc: "2.0",
      ...value,
    });
  },
);

test.prop(
  [
    fc.constantFrom(
      {
        header: "Content-Type: application/vscode-jsonrpc",
        error: "content length",
      },
      {
        header: "Content-Length: 4\r\ncontent-length: 4",
        error: "content length",
      },
      { header: "Content-Length: 0", error: "content length" },
      { header: "Content-Length: -4", error: "content length" },
      { header: "Content-Length: 4.5", error: "content length" },
      { header: "Content-Length: 7340033", error: "content length" },
      {
        header:
          "Content-Length: 4\r\nContent-Type: application/vscode-jsonrpc; charset=utf-16",
        error: "encoding",
      },
      {
        header:
          "Content-Length: 4\r\nContent-Type: application/vscode-jsonrpc\r\nContent-Type: application/vscode-jsonrpc",
        error: "encoding",
      },
    ),
    fc.nat(),
  ],
  propertySettings(100),
)(
  "不正なヘッダーは分割して受信しても本文の通知前に拒否する",
  ({ header, error }, cut) => {
    const bytes = Buffer.from(`${header}\r\n\r\nnull`);
    const boundary = cut % (bytes.length - 4);
    const frames = new LspFrames();
    const seen: unknown[] = [];
    const collect = (message: unknown) => seen.push(message);
    frames.push(bytes.subarray(0, boundary), collect);
    expect(() => frames.push(bytes.subarray(boundary), collect)).toThrow(
      errorWithMessage(error),
    );
    expect(seen).toEqual([]);
  },
);

test.prop(
  [fc.integer({ min: 0x80, max: 0xbf }), fc.nat()],
  propertySettings(100),
)(
  "継続バイトだけの不正な UTF-8 を代替文字へ置き換えて通知しない",
  (invalidByte, cut) => {
    const bytes = Buffer.concat([
      Buffer.from('Content-Length: 3\r\n\r\n"'),
      Buffer.from([invalidByte]),
      Buffer.from('"'),
    ]);
    const boundary = cut % bytes.length;
    const frames = new LspFrames();
    const seen: unknown[] = [];
    const collect = (message: unknown) => seen.push(message);
    frames.push(bytes.subarray(0, boundary), collect);
    expect(() => frames.push(bytes.subarray(boundary), collect)).toThrow(
      errorWithMessage(/UTF-8/i),
    );
    expect(seen).toEqual([]);
  },
);
