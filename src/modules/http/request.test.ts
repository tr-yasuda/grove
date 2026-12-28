import { expect, test } from "vitest";
import { requestAtLine } from "./request.ts";

test("カーソルを置いたブロックの前後を除き、本文のUTF-8とCRLFを維持する", () => {
  const source = [
    "GET http://127.0.0.1:3000/first",
    "### 2件目",
    "# フォームを送信する",
    "POST http://localhost:3000/forms?",
    "Content-Type: text/html",
    "",
    "<name>試験</name>",
    "<value>2</value>",
    "### 3件目",
    "GET http://[::1]:3000/last",
  ].join("\r\n");
  expect(requestAtLine(source, 8)).toEqual({
    kind: "preview",
    request: {
      line: 4,
      method: "POST",
      url: "http://localhost:3000/forms?",
      headers: [["Content-Type", "text/html"]],
      body: "<name>試験</name>\r\n<value>2</value>",
    },
  });
});

test.each([
  ["外部の URL", "GET http://example.invalid/", "destination"],
  ["相対 URL", "GET /orders", "destination"],
  ["HTTPS", "GET https://localhost/", "destination"],
  ["URL内の認証情報", "GET http://name@localhost/orders", "destination"],
  ["HTTPフレーミング", "POST http://localhost/\nContent-Length: 0", "header"],
  ["Host の上書き", "GET http://localhost/\nHost: other.invalid", "header"],
  ["ヘッダーの重複", "GET http://localhost/\nX-Name: 1\nx-name: 2", "header"],
  ["テンプレート", "POST http://localhost/\n\n{{payload}}", "unsupported"],
  ["ファイル参照", "POST http://localhost/\n\n< payload.txt", "unsupported"],
  ["レスポンススクリプト", "GET http://localhost/\n\n> {%\n%}", "unsupported"],
  [
    "ヘッダー上限",
    `GET http://localhost/\nX-Large: ${"a".repeat(16 * 1024)}`,
    "headerSize",
  ],
  [
    "ヘッダーの先頭空白を含む上限",
    `GET http://localhost/\nX-Large:${" ".repeat(16 * 1024)}ok`,
    "headerSize",
  ],
  ["本文上限", `POST http://localhost/\n\n${"あ".repeat(90_000)}`, "bodySize"],
  [
    "ファイル上限",
    `POST http://localhost/\n\n${"a".repeat(512 * 1024)}`,
    "fileSize",
  ],
])("%sがあるリクエストを確認時に拒否する", (_, text, problem) => {
  expect(requestAtLine(text, 1)).toEqual({ kind: "invalid", problem });
});

test("ヘッダー両端の空白のみを除き、途中の空白と NBSP は送信値に残す", () => {
  expect(
    requestAtLine("GET http://localhost/\nX-Name:\t a  b\u00a0 \t", 2),
  ).toMatchObject({
    kind: "preview",
    request: { headers: [["X-Name", "a  b\u00a0"]] },
  });
});

test.each([
  [-1, "範囲外の行番号"],
  [1.5, "小数の行番号"],
  [2, "ファイル末尾より後の行番号"],
])("%i の %s ではリクエストを作らない", (line) => {
  expect(requestAtLine("GET http://localhost/", line)).toEqual({
    kind: "invalid",
    problem: "requestLine",
  });
});

test.each([
  ["注釈だけのブロック", "# 次に送信する", "requestLine"],
  ["無効なポート", "GET http://localhost:65536/", "destination"],
  ["ポート0", "GET http://localhost:0/", "destination"],
  ["区切りのないヘッダー", "GET http://localhost/\nX-Name", "header"],
  ["空白を含むヘッダー名", "GET http://localhost/\nX Name: test", "header"],
  ["HEAD の本文", "HEAD http://localhost/\n\n本文", "unsupported"],
])("%sでは送信できるプレビューを作らない", (_, source, problem) => {
  expect(requestAtLine(source, 1)).toEqual({ kind: "invalid", problem });
});

test("ヘッダーが空値のリクエストをプレビューに表示する", () => {
  expect(requestAtLine("GET http://localhost/\nX-Empty:\t ", 2)).toEqual({
    kind: "preview",
    request: {
      line: 1,
      method: "GET",
      url: "http://localhost/",
      headers: [["X-Empty", ""]],
      body: "",
    },
  });
});

test("本文の UTF-8 バイト数が上限に等しい場合は全文を表示する", () => {
  const body = "🌱".repeat(64 * 1024);
  const source = `POST http://localhost/\n\n${body}`;
  expect(requestAtLine(source, 1)).toEqual({
    kind: "preview",
    request: {
      line: 1,
      method: "POST",
      url: "http://localhost/",
      headers: [],
      body,
    },
  });
  expect(requestAtLine(source + "a", 1)).toEqual({
    kind: "invalid",
    problem: "bodySize",
  });
});
