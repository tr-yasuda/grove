import { expect, test } from "vitest";
import { LspFrames, MAX_LSP_FRAME_BYTES } from "./frames.ts";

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

test("必須ヘッダーの重複と受信上限超過を本文の割り当て前に拒否する", () => {
  for (const header of [
    "Content-Length: 1\r\nContent-Length: 1",
    `Content-Length: ${MAX_LSP_FRAME_BYTES + 1}`,
    "Content-Type: application/vscode-jsonrpc",
    "Content-Length: 5\r\nContent-Type: application/vscode-jsonrpc; charset=utf-16",
  ]) {
    const frames = new LspFrames();
    expect(() =>
      frames.push(Buffer.from(header + "\r\n\r\n"), () => {
        throw Error("不正なフレームを読み出しました");
      }),
    ).toThrow(/Invalid LSP content length|Unsupported LSP encoding/);
  }
});
