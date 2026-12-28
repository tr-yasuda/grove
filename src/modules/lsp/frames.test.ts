import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { expect, test } from "vitest";
import {
  encodeLspFrame,
  LspFrames,
  LspFrameTooLarge,
  MAX_LSP_FRAME_BYTES,
} from "./frames.ts";

test("UTF-8の文字とヘッダーの境界が分割された複数のLSPメッセージを読む", () => {
  const payload = '{"jsonrpc":"2.0","id":1,"result":"日😺"}';
  const bytes = Buffer.from(
    `Content-Length: ${Buffer.byteLength(payload)}\r\n` +
      "Content-Type: application/vscode-jsonrpc; charset=utf-8\r\n\r\n" +
      payload +
      "Content-Length: 4\r\n\r\nnull",
  );
  const frames = new LspFrames();
  const results: unknown[] = [];
  for (let offset = 0; offset < bytes.length; offset++) {
    frames.push(bytes.subarray(offset, offset + 1), (message) =>
      results.push(message),
    );
  }
  expect(results).toEqual([{ jsonrpc: "2.0", id: 1, result: "日😺" }, null]);
});

test("必須ヘッダーの重複や不正な値を本文の割り当て前に拒否する", () => {
  for (const header of [
    "Content-Length: 1\r\nContent-Length: 1",
    "Content-Length: Content-Length: 2",
    "Content-Type: application/vscode-jsonrpc",
    "Content-Length: 5\r\nContent-Type: application/vscode-jsonrpc; charset=utf-16",
  ]) {
    const frames = new LspFrames();
    expect(() =>
      frames.push(Buffer.from(header + "\r\n\r\n"), () => {
        throw Error("不正なフレームを読み出しました");
      }),
    ).toThrow(
      errorWithMessage(/Invalid LSP content length|Unsupported LSP encoding/),
    );
  }
});

test("受信上限を超えた本文を割り当てる前にフレーム長の超過を返す", () => {
  const frames = new LspFrames();
  expect(() =>
    frames.push(
      Buffer.from(`Content-Length: ${MAX_LSP_FRAME_BYTES + 1}\r\n\r\n`),
      () => {
        throw Error("不正なフレームを読み出しました");
      },
    ),
  ).toThrow(LspFrameTooLarge);
});

test("ヘッダーの上限で終端を受け取れない場合は本文を待たずに停止する", () => {
  const frames = new LspFrames();
  const collected: unknown[] = [];
  const collect = (message: unknown) => collected.push(message);
  frames.push(Buffer.from("a".repeat(4095)), collect);
  expect(collected).toEqual([]);
  expect(() => frames.push(Buffer.from("a"), collect)).toThrow(
    errorWithMessage("LSP header too large"),
  );
  expect(collected).toEqual([]);
});

test("メッセージ上限は JSON-RPC の本文の UTF-8 バイト数に適用する", () => {
  const limit = 7 * 1024 * 1024;
  const empty = '{"jsonrpc":"2.0","id":1,"result":""}';
  const result = "a".repeat(limit - Buffer.byteLength(empty));
  const valid = encodeLspFrame({ id: 1, result });
  const frames = new LspFrames();
  const decoded: unknown[] = [];
  frames.push(valid, (value) => decoded.push(value));
  expect(decoded).toEqual([{ jsonrpc: "2.0", id: 1, result }]);
  expect(() => encodeLspFrame({ id: 1, result: result + "a" })).toThrow(
    errorWithMessage("LSP frame too large"),
  );
});

test("拡張ヘッダーを本文の長さや文字コードと混同せず、1バイトの JSON を読み取る", () => {
  const frames = new LspFrames();
  const received: unknown[] = [];
  frames.push(
    Buffer.from(
      "X-Content-Length: 200\r\nX-Content-Type: text/plain; charset=latin1\r\n" +
        "Content-Length: 1\r\n\r\n0",
    ),
    (value) => received.push(value),
  );
  expect(received).toEqual([0]);
});

test.each(["utf-8x", "xutf8", "utf-16"])(
  "空白なしの charset=%s を UTF-8 と取り違えない",
  (charset) => {
    const received: unknown[] = [];
    const bytes = Buffer.from(
      "Content-Length: 2\r\n" +
        `Content-Type: application/vscode-jsonrpc;charset=${charset}\r\n\r\n{}`,
    );
    expect(() =>
      new LspFrames().push(bytes, (value) => received.push(value)),
    ).toThrow(errorWithMessage("Unsupported LSP encoding"));
    expect(received).toEqual([]);
  },
);

test("ヘッダーの終端を分割した場合も最後の1バイトまでを上限に数える", () => {
  const received: unknown[] = [];
  const accept = (value: unknown) => received.push(value);
  function finishHeader(length: number) {
    const frames = new LspFrames();
    const header = "Content-Length: 2\r\nX-Info: ".padEnd(length - 4, "a");
    frames.push(Buffer.from(header + "\r\n"), accept);
    return () => frames.push(Buffer.from("\r\n{}"), accept);
  }
  const withinLimit = finishHeader(4096);
  withinLimit();
  expect(received).toEqual([{}]);
  expect(finishHeader(4097)).toThrow(errorWithMessage("LSP header too large"));
  expect(received).toEqual([{}]);
});
